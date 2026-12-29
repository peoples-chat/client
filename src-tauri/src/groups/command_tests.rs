// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: the tests of crates/marmot-uniffi/src/commands/group.rs and chat_list.rs
// (direct conversations)
//! The commands over a real runtime and a relay in this process.

use std::{future::Future, time::Duration};

use cgka_traits::TransportEndpoint;
use marmot_app::AccountSetupRequest;
use serde_json::{Value, json};
use tauri::{
    App, Manager,
    test::{MockRuntime, mock_builder, mock_context, noop_assets},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    sync::mpsc,
};

use super::*;
use crate::{
    commands::chats::command_tests::{TURN, relay},
    groups::MemberResolutionStatus as Status,
    ipc::SelfMembership,
    messages::SendAcceptDisposition,
    runtime::{
        MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    },
    scope::ScopeAccount,
};

/// A key that has published nothing.
const STRANGER: &str = "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5";
/// One pixel.
const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==";

/// Accounts on one relay and in one runtime, and the app's state around them.
pub(crate) struct Kit {
    _app_data: tempfile::TempDir,
    pub(crate) relay: relay::TestRelay,
    _turn: tokio::sync::MutexGuard<'static, ()>,
    pub(crate) owner: AppRuntime,
    app: App<MockRuntime>,
}

impl Kit {
    pub(crate) async fn new() -> Self {
        let turn = TURN.lock().await;
        let relay = relay::TestRelay::start().await;
        let app_data = tempfile::tempdir().expect("temporary directory");
        let config = testing::config(vec![relay.url().to_owned()], MemorySecretStore::default());
        let owner = RuntimeOwner::new(MarmotHost::new(Some(app_data.path().to_owned()), config));
        owner.start().await.expect("start");
        let app = mock_builder()
            .manage(owner.clone())
            .build(mock_context(noop_assets()))
            .expect("build");
        // The session and the rest of the core's state, as the app has them.
        crate::launch::core_with(app.handle(), Err(crate::updates::UpdatesOff::NotInBuild));
        Self {
            _app_data: app_data,
            relay,
            _turn: turn,
            owner,
            app,
        }
    }

    /// A published account.
    pub(crate) async fn account(&self) -> ScopeAccount {
        let relays = vec![TransportEndpoint(self.relay.url().to_owned())];
        let runtime = self.owner.lease().expect("lease").runtime.clone();
        let account = runtime
            .create_identity(AccountSetupRequest {
                default_relays: relays.clone(),
                bootstrap_relays: relays.clone(),
                inbox_relays: relays,
                publish_missing_relay_lists: true,
                publish_initial_key_package: true,
                ..Default::default()
            })
            .await
            .expect("create an account")
            .account;
        ScopeAccount {
            account_ref: account.label,
            account_id_hex: account.account_id_hex,
        }
    }

    /// Makes an account the active one.
    pub(crate) async fn activate(&self, account: &ScopeAccount) -> U64Text {
        let session = self.session();
        let scope = session.activate(session.request(), account.clone()).await;
        scope.expect("activate").id().wire()
    }

    pub(crate) fn core(&self) -> State<'_, pc_domain::Core> {
        self.app.state()
    }

    pub(crate) fn runtime(&self) -> State<'_, AppRuntime> {
        self.app.state()
    }

    pub(crate) fn session(&self) -> State<'_, SessionState> {
        self.app.state()
    }

    async fn create(
        &self,
        scope: U64Text,
        name: &str,
        members: &[&str],
        options: Value,
    ) -> Result<GroupCreationResult, OpenError> {
        let options = serde_json::from_value(options).expect("options");
        let (runtime, session) = (self.runtime(), self.session());
        create_group(scope, name.into(), refs(members), options, runtime, session).await
    }

    /// A group of the active account with people who can all be added.
    pub(crate) async fn group(&self, scope: U64Text, members: &[&str]) -> String {
        let result = self.create(scope, "Club", members, json!({})).await;
        result
            .expect("create")
            .created
            .expect("a group")
            .group_id_hex
    }

    pub(crate) async fn snapshot(&self, scope: U64Text, group: &str) -> GroupConversationSnapshot {
        let (runtime, session) = (self.runtime(), self.session());
        group_conversation_snapshot(scope, group.into(), runtime, session)
            .await
            .expect("read the group")
    }

    async fn invite(
        &self,
        scope: U64Text,
        group: &str,
        members: &[&str],
        admins: &[&str],
    ) -> Result<GroupInviteResult, OpenError> {
        let (runtime, session) = (self.runtime(), self.session());
        let (members, admins) = (refs(members), refs(admins));
        invite_members(scope, group.into(), members, admins, runtime, session).await
    }

    async fn remove(
        &self,
        scope: U64Text,
        group: &str,
        members: &[&str],
    ) -> Result<GroupMutationResult, OpenError> {
        let (runtime, session) = (self.runtime(), self.session());
        remove_members(scope, group.into(), refs(members), runtime, session).await
    }

    pub(crate) async fn promote(
        &self,
        scope: U64Text,
        group: &str,
        member: &str,
    ) -> Result<GroupMutationResult, OpenError> {
        let (runtime, session) = (self.runtime(), self.session());
        promote_admin(scope, group.into(), member.into(), runtime, session).await
    }

    async fn demote(
        &self,
        scope: U64Text,
        group: &str,
        member: &str,
    ) -> Result<GroupMutationResult, OpenError> {
        let (runtime, session) = (self.runtime(), self.session());
        demote_admin(scope, group.into(), member.into(), runtime, session).await
    }

    async fn step_down(
        &self,
        scope: U64Text,
        group: &str,
    ) -> Result<GroupMutationResult, OpenError> {
        let (runtime, session) = (self.runtime(), self.session());
        self_demote_admin(scope, group.into(), runtime, session).await
    }

    pub(crate) async fn rename(
        &self,
        scope: U64Text,
        group: &str,
        name: Option<&str>,
        description: Option<&str>,
    ) -> Result<SendSummary, OpenError> {
        let (runtime, session) = (self.runtime(), self.session());
        let (name, description) = (name.map(Into::into), description.map(Into::into));
        update_group_profile(scope, group.into(), name, description, runtime, session).await
    }

    async fn avatar_url(
        &self,
        scope: U64Text,
        group: &str,
        url: Option<&str>,
    ) -> Result<SendSummary, OpenError> {
        let (runtime, session) = (self.runtime(), self.session());
        let url = url.map(Into::into);
        update_group_avatar_url(scope, group.into(), url, None, None, runtime, session).await
    }

    async fn image(
        &self,
        scope: U64Text,
        group: &str,
        data: &str,
    ) -> Result<SendSummary, OpenError> {
        let (runtime, session) = (self.runtime(), self.session());
        let (data, media_type) = (data.into(), "image/png".into());
        update_group_image(scope, group.into(), data, media_type, runtime, session).await
    }

    async fn direct(
        &self,
        scope: U64Text,
        person: &str,
        disappearing: u32,
    ) -> Result<String, OpenError> {
        let (runtime, session) = (self.runtime(), self.session());
        start_direct_conversation(scope, person.into(), disappearing, runtime, session).await
    }

    async fn existing(
        &self,
        scope: U64Text,
        person: &str,
    ) -> Result<Option<ExistingDirectConversation>, OpenError> {
        let (runtime, session) = (self.runtime(), self.session());
        existing_direct_conversation(scope, person.into(), runtime, session).await
    }

    pub(crate) async fn accept(
        &self,
        scope: U64Text,
        group: &str,
    ) -> Result<GroupRecord, OpenError> {
        settled(|| accept_group_invite(scope, group.into(), self.runtime(), self.session())).await
    }

    async fn decline(
        &self,
        scope: U64Text,
        group: &str,
    ) -> Result<GroupInviteDeclineResult, OpenError> {
        settled(|| decline_group_invite(scope, group.into(), self.runtime(), self.session())).await
    }

    /// Waits for an invitation to arrive, and until the account's worker has the group: its row is there before.
    pub(crate) async fn invited(&self, account: &ScopeAccount, group: &str) {
        let runtime = self.owner.lease().expect("lease").runtime.clone();
        let id = group_id_from_hex(group).expect("an id");
        let arrives = async {
            while runtime
                .group_conversation_snapshot(&account.account_ref, &id)
                .await
                .is_err()
            {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        };
        let arrived = tokio::time::timeout(Duration::from_secs(60), arrives).await;
        arrived.expect("the invitation in time");
    }
}

/// Calls again while a sync holds the account's worker, which refuses before it changed anything.
pub(crate) async fn settled<T, F>(call: impl Fn() -> F) -> Result<T, OpenError>
where
    T: serde::Serialize,
    F: Future<Output = Result<T, OpenError>>,
{
    let deadline = tokio::time::Instant::now() + Duration::from_secs(60);
    loop {
        let answer = call().await;
        match &answer {
            Err(error)
                if wire(error)["code"] == "AccountWorkerBusy"
                    && tokio::time::Instant::now() < deadline => {}
            _ => return answer,
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn refs(members: &[&str]) -> Vec<String> {
    members.iter().map(|id| (*id).to_owned()).collect()
}

pub(crate) fn wire(value: impl serde::Serialize) -> Value {
    serde_json::to_value(value).expect("serialise")
}

pub(crate) fn code<T>(result: Result<T, OpenError>) -> Value {
    wire(result.err().expect("refused"))["code"].clone()
}

/// What became of each person, without the order of requests for the same thing.
fn statuses(outcomes: &[crate::groups::MemberResolutionOutcome]) -> Vec<(&str, Status)> {
    outcomes
        .iter()
        .map(|outcome| (outcome.account_id_hex.as_str(), outcome.status))
        .collect()
}

fn admins(state: &GroupManagementState) -> Vec<&str> {
    let actions = state.member_actions.iter();
    let mut ids: Vec<&str> = actions
        .filter(|action| action.is_admin)
        .map(|action| action.member_id_hex.as_str())
        .collect();
    ids.sort_unstable();
    ids
}

#[tokio::test(flavor = "multi_thread")]
async fn a_group_is_created_with_those_who_can_be_added() {
    let kit = Kit::new().await;
    let (me, bo) = (kit.account().await, kit.account().await);
    let scope = kit.activate(&me).await;
    let members = [STRANGER, bo.account_id_hex.as_str()];
    let result = kit
        .create(
            scope,
            "Club",
            &members,
            json!({ "description": "About", "disappearingMessageSecs": 3600 }),
        )
        .await
        .expect("create");
    let outcomes = statuses(&result.member_outcomes);
    assert_eq!(outcomes.len(), 2);
    assert_eq!(outcomes[0].0, STRANGER, "in the order of the request");
    assert_ne!(outcomes[0].1, Status::Selected);
    assert_eq!(outcomes[1], (bo.account_id_hex.as_str(), Status::Selected));
    assert_eq!(result.member_outcomes[1].selected_device_count, 1);
    assert_eq!(result.member_outcomes[0].selected_device_count, 0);

    let created = result.created.expect("a group");
    assert_eq!(created.chat_list_row.group_id_hex, created.group_id_hex);
    assert_eq!(created.chat_list_row.group_name, "Club");
    let group = kit.snapshot(scope, &created.group_id_hex).await.details;
    assert_eq!(group.group.name, "Club");
    assert_eq!(group.group.description, "About");
    assert_eq!(group.group.disappearing_message_secs, 3600);
    assert_eq!(group.members.len(), 2);

    let owed = pending_welcome_deliveries(scope, kit.runtime(), kit.session()).await;
    assert!(
        owed.expect("read").is_empty(),
        "the relay took the invitation"
    );
}

/// The note to self a new profile gets (#395): a group with nobody else in it, named "Note to self". The app knows it by
/// that name and by its one member, the account, as `src/features/chats/noteToSelf.ts` reads them.
#[tokio::test(flavor = "multi_thread")]
async fn a_group_of_the_account_alone_is_made_and_pinned() {
    let kit = Kit::new().await;
    let me = kit.account().await;
    let scope = kit.activate(&me).await;
    let result = kit.create(scope, "Note to self", &[], json!({})).await;
    let result = result.expect("create");
    assert!(result.member_outcomes.is_empty());
    let created = result.created.expect("a group without other members");
    assert_eq!(created.chat_list_row.group_name, "Note to self");
    assert_eq!(
        created.chat_list_row.conversation_kind,
        crate::chats::ChatConversationKind::Group
    );
    let page = |ids: Vec<String>| group_member_ids_page(scope, ids, kit.runtime(), kit.session());
    let ids = page(vec![created.group_id_hex.clone()])
        .await
        .expect("read");
    assert_eq!(ids[0].member_ids_hex, [me.account_id_hex.as_str()]);

    let (runtime, session) = (kit.runtime(), kit.session());
    let pinned = crate::commands::chats::set_chat_pinned(
        scope,
        created.group_id_hex.clone(),
        true,
        runtime,
        session,
    );
    pinned.await.expect("pin");
}

#[tokio::test(flavor = "multi_thread")]
async fn nothing_is_created_when_nobody_can_be_added() {
    let kit = Kit::new().await;
    let me = kit.account().await;
    let scope = kit.activate(&me).await;
    let result = kit.create(scope, "Club", &[STRANGER], json!({})).await;
    let result = result.expect("an answer");
    assert!(result.created.is_none());
    assert_eq!(result.member_outcomes.len(), 1);
    assert_eq!(result.member_outcomes[0].account_id_hex, STRANGER);
    assert_ne!(result.member_outcomes[0].status, Status::Selected);
    let refused = kit.create(scope, "Club", &["nobody"], json!({})).await;
    assert_eq!(code(refused), "InvalidIdentity");
    let chats = kit.owner.lease().expect("lease");
    let chats = chats.runtime.chat_list(&me.account_ref, true);
    assert!(chats.expect("read").is_empty());

    // Without people it is the account's own group.
    let alone = kit.create(scope, "Mine", &[], json!({})).await;
    let alone = alone.expect("create");
    assert!(alone.created.is_some() && alone.member_outcomes.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn people_are_looked_up_ahead_of_the_creation() {
    let kit = Kit::new().await;
    let (me, bo) = (kit.account().await, kit.account().await);
    let scope = kit.activate(&me).await;
    let members = refs(&[&bo.account_id_hex, &bo.account_id_hex.to_uppercase()]);
    let summary =
        prewarm_group_member_key_packages(scope, members, kit.runtime(), kit.session()).await;
    let summary = summary.expect("look up");
    assert_eq!(summary.requested_members, 2);
    assert_eq!(summary.unique_members, 1);
    let nobody = refs(&["nobody"]);
    let refused =
        prewarm_group_member_key_packages(scope, nobody, kit.runtime(), kit.session()).await;
    assert_eq!(code(refused), "InvalidIdentity");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_group_is_read_as_its_members_and_what_can_be_done() {
    let kit = Kit::new().await;
    let (me, bo) = (kit.account().await, kit.account().await);
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[&bo.account_id_hex]).await;
    let GroupConversationSnapshot {
        details,
        management_state: state,
    } = kit.snapshot(scope, &group.to_uppercase()).await;
    assert_eq!(details.group.group_id_hex, group);
    assert_eq!(details.group.admins, [me.account_id_hex.as_str()]);
    assert_eq!(details.mls_state.member_count, 2);
    let own = details.members.iter().find(|member| member.is_self);
    let own = own.expect("the account itself");
    assert_eq!(own.member_id_hex, me.account_id_hex);
    assert!(own.is_admin && own.local && own.npub.starts_with("npub1"));
    assert_eq!(own.device_count, 1);
    assert_eq!(state.my_account_id_hex, me.account_id_hex);
    assert!(state.is_self_admin && state.is_last_admin && state.can_invite);
    let actions = state.member_actions.iter();
    let other = actions.clone().find(|action| !action.is_self);
    let other = other.expect("the other one");
    assert!(other.can_remove && other.can_promote && !other.can_demote);

    let roster = group_roster(scope, group.clone(), kit.runtime(), kit.session());
    let roster = roster.await.expect("read");
    assert_eq!(roster.member_count, 2);
    assert!(roster.members == details.members);
    let page = |ids: Vec<String>| group_member_ids_page(scope, ids, kit.runtime(), kit.session());
    let ids = page(vec![group.clone()]).await.expect("read");
    assert_eq!(ids.len(), 1);
    let mut members = ids[0].member_ids_hex.clone();
    members.sort();
    let mut expected = vec![me.account_id_hex.clone(), bo.account_id_hex.clone()];
    expected.sort();
    assert_eq!(members, expected);
    assert_eq!(ids[0].admin_ids_hex, [me.account_id_hex.as_str()]);

    let too_many = page(vec![group.clone(); 101]).await;
    assert_eq!(
        wire(too_many.expect_err("refused")),
        json!({ "code": "InvalidGroupMembershipPage", "maxGroups": 100 })
    );
    assert_eq!(code(page(vec!["nothex".into()]).await), "InvalidHex");
    let unknown = page(vec![group, "ab".repeat(16)]).await;
    assert_eq!(code(unknown), "UnknownGroup");
    let unknown = group_conversation_snapshot(scope, "ab".repeat(16), kit.runtime(), kit.session());
    assert_eq!(code(unknown.await), "UnknownGroup");
}

#[tokio::test(flavor = "multi_thread")]
async fn members_are_invited_made_admins_and_removed() {
    let kit = Kit::new().await;
    let me = kit.account().await;
    let (bo, cleo) = (kit.account().await, kit.account().await);
    let (bo_id, cleo_id) = (bo.account_id_hex.as_str(), cleo.account_id_hex.as_str());
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[]).await;

    let nobody = kit.invite(scope, &group, &[STRANGER], &[]).await;
    let nobody = nobody.expect("an answer");
    assert!(nobody.invite.summary.is_none(), "nothing was changed");
    assert_eq!(nobody.invite.member_outcomes.len(), 1);
    assert_eq!(nobody.details.members.len(), 1);
    assert_eq!(
        code(kit.invite(scope, &group, &["nobody"], &[]).await),
        "InvalidIdentity"
    );

    let link = format!("nostr:{cleo_id}");
    let members = [bo_id, STRANGER, &link];
    let invited = kit.invite(scope, &group, &members, &[bo_id]).await;
    let invited = invited.expect("invite");
    let outcomes = statuses(&invited.invite.member_outcomes);
    assert_eq!(outcomes[0], (bo_id, Status::Selected));
    assert_ne!(outcomes[1].1, Status::Selected);
    assert_eq!(outcomes[2], (cleo_id, Status::Selected));
    let summary = invited.invite.summary.expect("a change");
    assert_eq!(summary.accept_disposition, SendAcceptDisposition::Published);
    assert_eq!(invited.details.members.len(), 3);
    let mut both = vec![me.account_id_hex.as_str(), bo_id];
    both.sort_unstable();
    assert_eq!(admins(&invited.management_state), both);

    assert_eq!(
        code(kit.promote(scope, &group, bo_id).await),
        "AlreadyAdmin"
    );
    assert_eq!(code(kit.demote(scope, &group, cleo_id).await), "NotAdmin");
    assert_eq!(
        code(kit.promote(scope, &group, STRANGER).await),
        "MemberNotInGroup"
    );
    assert_eq!(
        code(kit.remove(scope, &group, &[&me.account_id_hex]).await),
        "AdminCannotSelfRemove"
    );
    let promoted = kit.promote(scope, &group, &link).await.expect("promote");
    assert_eq!(admins(&promoted.management_state).len(), 3);
    let demoted = kit.demote(scope, &group, cleo_id).await.expect("demote");
    assert_eq!(admins(&demoted.management_state), both);

    let removed = kit.remove(scope, &group, &[&link]).await.expect("remove");
    assert_eq!(removed.details.members.len(), 2);
    assert!(
        removed
            .details
            .members
            .iter()
            .all(|m| m.member_id_hex != cleo_id)
    );

    let down = kit.step_down(scope, &group).await.expect("step down");
    assert!(!down.management_state.is_self_admin);
    assert_eq!(admins(&down.management_state), [bo_id]);
    for refused in [
        code(kit.invite(scope, &group, &[cleo_id], &[]).await),
        code(kit.remove(scope, &group, &[bo_id]).await),
        code(kit.promote(scope, &group, bo_id).await),
        code(kit.demote(scope, &group, bo_id).await),
    ] {
        assert_eq!(refused, "NotGroupAdmin");
    }
    assert_eq!(code(kit.step_down(scope, &group).await), "NotAdmin");
    assert_eq!(
        code(kit.rename(scope, &group, Some("Mine"), None).await),
        "NotGroupAdmin"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_last_admin_stays_one() {
    let kit = Kit::new().await;
    let (me, bo) = (kit.account().await, kit.account().await);
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[&bo.account_id_hex]).await;
    assert_eq!(
        code(kit.step_down(scope, &group).await),
        "WouldRemoveLastAdmin"
    );
    assert_eq!(
        code(kit.demote(scope, &group, &me.account_id_hex).await),
        "WouldRemoveLastAdmin"
    );
    let state = kit.snapshot(scope, &group).await.management_state;
    assert!(state.is_self_admin && state.is_last_admin);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_name_and_the_description_change_apart() {
    let kit = Kit::new().await;
    let me = kit.account().await;
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[]).await;
    let profile = || async {
        let record = kit.snapshot(scope, &group).await.details.group;
        (record.name, record.description)
    };
    kit.rename(scope, &group, Some("Choir"), None)
        .await
        .expect("rename");
    assert_eq!(profile().await, ("Choir".into(), String::new()));
    kit.rename(scope, &group, None, Some("We sing"))
        .await
        .expect("describe");
    assert_eq!(profile().await, ("Choir".into(), "We sing".into()));
    kit.rename(scope, &group, Some(""), Some(""))
        .await
        .expect("clear");
    assert_eq!(profile().await, (String::new(), String::new()));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_picture_is_checked_before_anything_is_sent() {
    let kit = Kit::new().await;
    let me = kit.account().await;
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[]).await;
    let epoch = kit.snapshot(scope, &group).await.details.mls_state.epoch;
    for bad in ["", "not base64!"] {
        let refused = kit.image(scope, &group, bad).await;
        assert_eq!(code(refused), "InvalidMediaReference", "{bad}");
    }
    // This runtime has no server for pictures.
    assert!(kit.image(scope, &group, PNG).await.is_err());
    let after = kit.snapshot(scope, &group).await.details;
    assert_eq!(after.mls_state.epoch, epoch, "nothing was changed");
    assert!(after.group.image_hash_hex.is_none());
    let bad = json!({ "initialImage": { "data": "not base64!", "mediaType": "image/png" } });
    let refused = kit.create(scope, "Club", &[], bad).await;
    assert_eq!(code(refused), "InvalidMediaReference");
}

/// Takes pictures as a Blossom server does, and keeps what it got.
async fn image_server() -> (String, mpsc::UnboundedReceiver<Vec<u8>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let url = format!("http://{}", listener.local_addr().expect("address"));
    let (uploads, received) = mpsc::unbounded_channel();
    let base = url.clone();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let mut request = Vec::new();
            let mut buffer = [0; 4096];
            let (body_start, length, hash) = loop {
                let read = stream.read(&mut buffer).await.expect("read");
                assert!(read > 0, "the request ended early");
                request.extend_from_slice(&buffer[..read]);
                let Some(end) = request.windows(4).position(|part| part == b"\r\n\r\n") else {
                    continue;
                };
                let head = String::from_utf8_lossy(&request[..end]).to_lowercase();
                let header = |name: &str| {
                    let mut lines = head.lines();
                    let line = lines.find_map(|line| line.strip_prefix(&format!("{name}:")));
                    line.expect("the header").trim().to_owned()
                };
                let length: usize = header("content-length").parse().expect("a length");
                break (end + 4, length, header("x-sha-256"));
            };
            while request.len() < body_start + length {
                let read = stream.read(&mut buffer).await.expect("read");
                assert!(read > 0, "the request ended early");
                request.extend_from_slice(&buffer[..read]);
            }
            // The test may be over.
            let _ = uploads.send(request.split_off(body_start));
            let body = json!({ "url": format!("{base}/{hash}.bin"), "sha256": hash }).to_string();
            let response = format!(
                "HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(response.as_bytes()).await.expect("answer");
        }
    });
    (url, received)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_groups_picture_is_named_without_its_keys_and_removed() {
    let (server, mut uploads) = image_server().await;
    let kit = Kit::new().await;
    let me = kit.account().await;
    let scope = kit.activate(&me).await;
    // The commands upload over HTTPS only; MDK's own tests put a picture on a group this way.
    let runtime = kit.owner.lease().expect("lease").runtime.clone();
    let account = me.account_ref.as_str();
    let plaintext = decode_picture(PNG).expect("a picture");
    let staged = runtime
        .stage_prepared_group_image(account, plaintext.clone(), "image/png".into())
        .await
        .expect("stage");
    let uploaded = runtime
        .upload_prepared_group_image_to_server_for_test(account, staged.upload_id, server)
        .await
        .expect("upload");
    let sent = uploads.recv().await.expect("an upload");
    assert!(!sent.windows(8).any(|part| part == &plaintext[..8]));
    let created = runtime
        .create_group_with_prepared_initial_image(account, "Club", &[], None, uploaded.upload_id)
        .await
        .expect("create");
    let group = hex::encode(created.operation.expect("a group").as_slice());

    let record = kit.snapshot(scope, &group).await.details.group;
    assert_eq!(record.image_hash_hex.as_ref().map(String::len), Some(64));
    let text = wire(&record).to_string().to_lowercase();
    assert!(!text.contains("key") && !text.contains("nonce"), "{text}");

    let cleared = clear_group_image(scope, group.clone(), kit.runtime(), kit.session());
    let summary = cleared.await.expect("clear");
    assert_eq!(summary.accept_disposition, SendAcceptDisposition::Published);
    let record = kit.snapshot(scope, &group).await.details.group;
    assert_eq!(record.image_hash_hex, None);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_picture_at_an_address_is_set_and_removed() {
    let kit = Kit::new().await;
    let me = kit.account().await;
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[]).await;
    let url = "https://pictures.example/a.png";
    kit.avatar_url(scope, &group, Some(url)).await.expect("set");
    let record = kit.snapshot(scope, &group).await.details.group;
    assert_eq!(record.avatar_url.as_deref(), Some(url));
    for bad in [
        "http://pictures.example/a.png",
        "https://me@pictures.example/a.png",
        "https://pictures.example/a.png#top",
        "a.png",
    ] {
        let answer = kit.avatar_url(scope, &group, Some(bad)).await;
        assert!(answer.is_err(), "{bad}");
    }
    kit.avatar_url(scope, &group, None).await.expect("remove");
    let record = kit.snapshot(scope, &group).await.details.group;
    assert_eq!(record.avatar_url, None);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_invitation_is_accepted_once() {
    let kit = Kit::new().await;
    let (me, bo) = (kit.account().await, kit.account().await);
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[&bo.account_id_hex]).await;
    kit.invited(&bo, &group).await;
    let bos = kit.activate(&bo).await;
    let before = kit.snapshot(bos, &group).await;
    assert!(before.details.group.pending_confirmation);
    assert_eq!(
        before.details.group.welcomer_account_id_hex,
        Some(me.account_id_hex)
    );
    assert!(!before.management_state.can_leave);
    let accepted = kit.accept(bos, &group).await.expect("accept");
    assert!(!accepted.pending_confirmation);
    let after = kit.snapshot(bos, &group).await;
    assert!(!after.details.group.pending_confirmation);
    assert!(after.management_state.can_leave);
    assert_eq!(code(kit.accept(bos, &group).await), "GroupInviteNotPending");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_invitation_is_declined() {
    let kit = Kit::new().await;
    let (me, bo) = (kit.account().await, kit.account().await);
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[&bo.account_id_hex]).await;
    kit.invited(&bo, &group).await;
    let bos = kit.activate(&bo).await;
    let declined = kit.decline(bos, &group).await.expect("decline");
    assert_eq!(declined.group.group_id_hex, group);
    assert!(declined.group.archived && !declined.group.pending_confirmation);
    assert_eq!(
        declined.summary.accept_disposition,
        SendAcceptDisposition::Published
    );
    assert_eq!(code(kit.accept(bos, &group).await), "GroupInviteNotPending");
    // Declining is leaving, which takes effect a moment later.
    let left = async {
        while kit
            .snapshot(bos, &group)
            .await
            .details
            .group
            .self_membership
            != SelfMembership::Left
        {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    let left = tokio::time::timeout(Duration::from_secs(60), left).await;
    left.expect("the account left in time");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_direct_chat_is_started_once() {
    let kit = Kit::new().await;
    let (me, bo) = (kit.account().await, kit.account().await);
    let bo_id = bo.account_id_hex.as_str();
    let scope = kit.activate(&me).await;
    assert!(kit.existing(scope, bo_id).await.expect("ask").is_none());
    let refused = kit.direct(scope, STRANGER, 0).await;
    let refused = wire(refused.expect_err("a stranger cannot be added"));
    assert!(
        [
            "MissingKeyPackage",
            "MissingMemberInboxRoute",
            "DirectoryLookupIncomplete"
        ]
        .map(Value::from)
        .contains(&refused["code"]),
        "{refused}"
    );
    let direct = kit.direct(scope, &format!("nostr:{bo_id}"), 60).await;
    let direct = direct.expect("start");
    let again = kit.direct(scope, bo_id, 3600).await.expect("start again");
    assert_eq!(again, direct);
    let group = kit.snapshot(scope, &direct).await.details.group;
    assert_eq!(group.disappearing_message_secs, 60, "as it was founded");
    assert_eq!(group.admins.len(), 2);
    let known = kit.existing(scope, bo_id).await.expect("ask");
    let known = known.expect("the chat");
    assert_eq!(known.group_id_hex, direct);
    assert!(known.reusable && !known.archived && !known.pending_confirmation);
    assert!(kit.existing(scope, STRANGER).await.expect("ask").is_none());
    assert_eq!(code(kit.existing(scope, "nobody").await), "InvalidIdentity");
    assert_eq!(
        code(kit.direct(scope, "nobody", 0).await),
        "InvalidIdentity"
    );
}

/// Add members (#924): people are added to a group after it was made, and the refusals are typed.
#[tokio::test(flavor = "multi_thread")]
async fn members_are_added_to_an_existing_group() {
    let kit = Kit::new().await;
    let (me, bo, cleo) = (
        kit.account().await,
        kit.account().await,
        kit.account().await,
    );
    let (bo_id, cleo_id) = (bo.account_id_hex.as_str(), cleo.account_id_hex.as_str());
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[bo_id]).await;

    // Somebody in the group already: MDK has no device of theirs to add, and changes nothing. The picker never offers
    // them (AddMembersPresentation.excludedInviteAccountIds); MDK would add a member's new device, so it is not refused
    // here before.
    let again = kit.invite(scope, &group, &[bo_id], &[]).await;
    assert_eq!(code(again), "Runtime");
    assert_eq!(kit.snapshot(scope, &group).await.details.members.len(), 2);

    let added = kit.invite(scope, &group, &[cleo_id, STRANGER], &[]).await;
    let added = added.expect("invite");
    assert!(added.invite.summary.is_some(), "a commit was published");
    let outcomes = statuses(&added.invite.member_outcomes);
    assert_eq!(outcomes[0], (cleo_id, Status::Selected));
    assert_eq!(outcomes[1].1, Status::MissingKeyPackage);
    assert_eq!(added.details.members.len(), 3);
    assert!(added.management_state.can_invite);

    let unknown = kit.invite(scope, &"ab".repeat(16), &[cleo_id], &[]).await;
    assert_eq!(code(unknown), "UnknownGroup");
    assert_eq!(
        code(kit.invite(scope, "nothex", &[cleo_id], &[]).await),
        "InvalidHex"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn commands_are_for_the_account_that_asked() {
    let kit = Kit::new().await;
    let (me, bo) = (kit.account().await, kit.account().await);
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[]).await;
    kit.activate(&bo).await;
    let roster = group_roster(scope, group.clone(), kit.runtime(), kit.session());
    let owed = pending_welcome_deliveries(scope, kit.runtime(), kit.session());
    for refused in [
        code(roster.await),
        code(owed.await),
        code(kit.create(scope, "Club", &[], json!({})).await),
        code(kit.invite(scope, &group, &[STRANGER], &[]).await),
        code(kit.rename(scope, &group, Some("Mine"), None).await),
        code(kit.accept(scope, &group).await),
        code(kit.direct(scope, &bo.account_id_hex, 0).await),
    ] {
        assert_eq!(refused, "scopeClosed");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_change_brings_a_suspended_runtime_back_and_a_read_does_not() {
    let kit = Kit::new().await;
    let me = kit.account().await;
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[]).await;
    kit.owner.suspend().await;
    let read = group_roster(scope, group.clone(), kit.runtime(), kit.session());
    assert_eq!(code(read.await), "runtimeUnavailable");
    kit.rename(scope, &group, Some("Awake"), None)
        .await
        .expect("rename");
    let record = kit.snapshot(scope, &group).await.details.group;
    assert_eq!(record.name, "Awake");
}
