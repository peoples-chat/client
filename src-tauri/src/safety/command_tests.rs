// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: the tests of crates/marmot-uniffi/src/commands/{attachment_storage,account,
// product_analytics}.rs, and the rules of crates/marmot-app/src/{user_blocks,moderation_reports,history_notices}.rs
//! The commands of the areas safety, network and storage, over a real runtime and a relay in this process.

use std::{future::Future, time::Duration};

use cgka_traits::{GroupId, TransportEndpoint};
use marmot_app::{AccountSetupReadiness, AccountSetupRequest};
use serde::Serialize;
use serde_json::{Value, json};
use tauri::{
    App, Manager,
    ipc::{Channel, InvokeResponseBody},
    test::{MockRuntime, mock_builder, mock_context, noop_assets},
};
use tokio::sync::mpsc;

use super::*;
use crate::{
    commands::{
        chats::command_tests::{TURN, relay},
        network::*,
        storage::*,
    },
    runtime::{
        MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    },
    scope::ScopeAccount,
    storage::{AttachmentKeepMedia, ChatStorageCursor, RetainedAttachmentsCursor},
    subscriptions::SubscriptionMessage,
};

/// A key that has published nothing.
const STRANGER: &str = "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5";

type Messages = mpsc::UnboundedReceiver<Value>;

/// Accounts on one relay and in one runtime, and the app's state around them.
struct Kit {
    _app_data: tempfile::TempDir,
    relay: relay::TestRelay,
    _turn: tokio::sync::MutexGuard<'static, ()>,
    owner: AppRuntime,
    app: App<MockRuntime>,
}

impl Kit {
    async fn new() -> Self {
        let turn = TURN.lock().await;
        let relay = relay::TestRelay::start().await;
        let app_data = tempfile::tempdir().expect("temporary directory");
        let mut config =
            testing::config(vec![relay.url().to_owned()], MemorySecretStore::default());
        // Ours has none, so it takes no destination for reports either.
        config.deployment.moderation_label_namespace = Some("chat.peoples.test".to_owned());
        let owner = RuntimeOwner::new(MarmotHost::new(Some(app_data.path().to_owned()), config));
        owner.start().await.expect("start");
        let registry = SubscriptionRegistry::new(owner.subscribe());
        let app = mock_builder()
            .manage(owner.clone())
            .manage(SessionState::new(registry.clone()))
            .manage(registry)
            .build(mock_context(noop_assets()))
            .expect("build");
        Self {
            _app_data: app_data,
            relay,
            _turn: turn,
            owner,
            app,
        }
    }

    /// A published account.
    async fn account(&self) -> ScopeAccount {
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
        until(|| {
            let readiness = runtime.account_setup_readiness(&account.account_id_hex);
            readiness.expect("readiness") == AccountSetupReadiness::NetworkReady
        })
        .await;
        ScopeAccount {
            account_ref: account.label,
            account_id_hex: account.account_id_hex,
        }
    }

    /// Makes an account the active one.
    async fn activate(&self, account: &ScopeAccount) -> U64Text {
        let session: State<'_, SessionState> = self.app.state();
        let scope = session.activate(session.request(), account.clone()).await;
        scope.expect("activate").id().wire()
    }

    /// A kit with one account, which is active.
    async fn with_account() -> (Self, ScopeAccount, U64Text) {
        let kit = Self::new().await;
        let account = kit.account().await;
        let scope = kit.activate(&account).await;
        (kit, account, scope)
    }

    fn runtime(&self) -> State<'_, AppRuntime> {
        self.app.state()
    }

    fn session(&self) -> State<'_, SessionState> {
        self.app.state()
    }

    fn registry(&self) -> State<'_, SubscriptionRegistry> {
        self.app.state()
    }

    async fn block(&self, scope: U64Text, person: &str) -> Result<(), OpenError> {
        block_user(scope, person.to_owned(), self.runtime(), self.session()).await
    }

    async fn unblock(&self, scope: U64Text, person: &str) -> Result<(), OpenError> {
        unblock_user(scope, person.to_owned(), self.runtime(), self.session()).await
    }

    async fn is_blocked(&self, scope: U64Text, person: &str) -> Result<bool, OpenError> {
        is_user_blocked(scope, person.to_owned(), self.runtime(), self.session()).await
    }

    async fn report(&self, scope: U64Text, group: &str, message: &str) -> Result<(), OpenError> {
        report_message(
            scope,
            group.to_owned(),
            message.to_owned(),
            ReportReason::Spam,
            "look at this".to_owned(),
            self.runtime(),
            self.session(),
        )
        .await
        .map(|_| ())
    }

    async fn reports(
        &self,
        scope: U64Text,
        group: &str,
        message: Option<&str>,
        after: Option<String>,
        limit: u32,
    ) -> Result<ContentReportPage, OpenError> {
        content_reports(
            scope,
            group.to_owned(),
            message.map(str::to_owned),
            after,
            limit,
            self.runtime(),
            self.session(),
        )
        .await
    }

    async fn to_team(&self, scope: U64Text, person: &str) -> Result<Value, OpenError> {
        submit_moderation_report(
            scope,
            person.to_owned(),
            ReportReason::Other,
            String::new(),
            ModerationReportOrigin::BlockAndReport,
            self.runtime(),
            self.session(),
        )
        .await
        .map(wire)
    }

    async fn lists(&self, scope: U64Text) -> Value {
        let lists = account_relay_lists(scope, self.runtime(), self.session()).await;
        wire(lists.expect("the lists"))
    }

    async fn nip65(&self, scope: U64Text, relays: &[&str]) -> Result<Value, OpenError> {
        set_account_nip65_relays(scope, owned(relays), self.runtime(), self.session())
            .await
            .map(wire)
    }

    async fn inbox(&self, scope: U64Text, relays: &[&str]) -> Result<Value, OpenError> {
        set_account_inbox_relays(scope, owned(relays), self.runtime(), self.session())
            .await
            .map(wire)
    }

    async fn key_packages(&self, scope: U64Text) -> Vec<Value> {
        let packages = local_account_key_packages(scope, self.runtime(), self.session()).await;
        packages
            .expect("key packages")
            .into_iter()
            .map(wire)
            .collect()
    }
}

fn wire(value: impl Serialize) -> Value {
    serde_json::to_value(value).expect("serialise")
}

fn owned(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| (*value).to_owned()).collect()
}

/// The code of what a command failed with.
fn code<T>(answer: Result<T, OpenError>) -> String {
    let Err(error) = answer else {
        panic!("it was not refused")
    };
    wire(error)["code"].as_str().expect("a code").to_owned()
}

async fn until(done: impl Fn() -> bool) {
    until_async(|| async { done() }).await;
}

async fn until_async<F: Future<Output = bool>>(done: impl Fn() -> F) {
    tokio::time::timeout(Duration::from_secs(30), async {
        while !done().await {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("in time");
}

fn channel<T>() -> (SubscriptionChannel<T>, Messages) {
    let (sender, messages) = mpsc::unbounded_channel();
    let channel = SubscriptionChannel(Channel::<SubscriptionMessage<T>>::new(move |body| {
        if let InvokeResponseBody::Json(text) = body {
            let _ = sender.send(serde_json::from_str(&text).expect("JSON"));
        }
        Ok(())
    }));
    (channel, messages)
}

async fn next(messages: &mut Messages) -> Value {
    tokio::time::timeout(Duration::from_secs(30), messages.recv())
        .await
        .expect("a message in time")
        .expect("a message")
}

#[tokio::test(flavor = "multi_thread")]
async fn a_block_is_published_followed_and_taken_back() {
    let (kit, account, scope) = Kit::with_account().await;
    let (sink, mut messages) = channel();
    let opened = open_blocked_users(scope, sink, kit.runtime(), kit.session(), kit.registry())
        .await
        .expect("open");
    let first = wire(&opened.snapshot);
    assert_eq!(first["users"], json!([]));

    kit.block(scope, STRANGER).await.expect("block");
    let update = next(&mut messages).await;
    assert_eq!(update["data"]["users"][0]["publicKey"], STRANGER);
    assert_eq!(update["data"]["users"][0]["isPrivate"], true);
    let revision = |value: &Value| value["revision"].as_str().expect("text").parse::<u64>();
    assert!(revision(&update["data"]).expect("a number") > revision(&first).expect("a number"));
    kit.registry().acknowledge(opened.sub_id.into());

    assert!(kit.is_blocked(scope, STRANGER).await.expect("read"));
    let listed = get_blocked_users(scope, kit.runtime(), kit.session()).await;
    assert_eq!(listed.expect("read")[0].public_key, STRANGER);

    // Once more is no error, nor is blocking oneself, which does nothing.
    kit.block(scope, STRANGER).await.expect("block again");
    kit.block(scope, &account.account_id_hex)
        .await
        .expect("oneself");
    assert!(
        !kit.is_blocked(scope, &account.account_id_hex)
            .await
            .expect("read")
    );

    kit.unblock(scope, STRANGER).await.expect("unblock");
    assert_eq!(next(&mut messages).await["data"]["users"], json!([]));
    assert!(!kit.is_blocked(scope, STRANGER).await.expect("read"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_block_of_nobody_or_for_another_account_is_refused() {
    let (kit, account, scope) = Kit::with_account().await;
    assert_eq!(code(kit.block(scope, "nobody").await), "InvalidIdentity");
    let asked = kit.is_blocked(scope, "nobody").await;
    assert_eq!(code(asked), "InvalidIdentity");

    // Blocks are one account's own.
    kit.block(scope, STRANGER).await.expect("block");
    let other = kit.account().await;
    let other_scope = kit.activate(&other).await;
    assert!(!kit.is_blocked(other_scope, STRANGER).await.expect("read"));
    assert_eq!(code(kit.block(scope, STRANGER).await), "scopeClosed");
    let (sink, _messages) = channel();
    let opened = open_blocked_users(scope, sink, kit.runtime(), kit.session(), kit.registry());
    assert_eq!(code(opened.await), "scopeClosed");
    let back = kit.activate(&account).await;
    assert!(kit.is_blocked(back, STRANGER).await.expect("read"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_report_reaches_the_admins_who_dismiss_it() {
    let kit = Kit::new().await;
    let (alice, bob) = (kit.account().await, kit.account().await);
    let runtime = kit.owner.lease().expect("lease").runtime.clone();
    let (alice_id, bob_id) = (&alice.account_id_hex, &bob.account_id_hex);
    let created = runtime
        .create_group(alice_id, "Club", std::slice::from_ref(bob_id), None)
        .await
        .expect("create");
    let group: GroupId = created.operation.expect("a group");
    let group_hex = hex::encode(group.as_slice());
    until(|| {
        let row = runtime.chat_list_row(bob_id, &group_hex);
        row.expect("read the row").is_some()
    })
    .await;
    until_async(|| async { runtime.accept_group_invite(bob_id, &group).await.is_ok() }).await;
    let sent = runtime
        .send_message(alice_id, &group, b"bad words".to_vec())
        .await
        .expect("send");
    drop(sent);
    let query = || marmot_app::TimelineMessageQuery {
        group_id_hex: Some(group_hex.clone()),
        search: Some("bad words".to_owned()),
        ..Default::default()
    };
    let found = || {
        let page = runtime.timeline_messages_with_query(bob_id, query());
        page.expect("read")
            .messages
            .first()
            .map(|message| message.message_id_hex.clone())
    };
    until(|| found().is_some()).await;
    let message = found().expect("the message");

    let scope = kit.activate(&bob).await;
    let blank = kit.report(scope, &group_hex, " ").await;
    assert_eq!(code(blank), "InvalidHex");
    let no_group = kit.report(scope, "xx", &message).await;
    assert_eq!(code(no_group), "InvalidHex");
    kit.report(scope, &group_hex.to_uppercase(), &message.to_uppercase())
        .await
        .expect("report");

    let scope = kit.activate(&alice).await;
    until_async(|| async {
        let page = kit.reports(scope, &group_hex, None, None, 100).await;
        !page.expect("read").reports.is_empty()
    })
    .await;
    let page = kit.reports(scope, &group_hex, Some(&message), None, 100);
    let page = wire(page.await.expect("read"));
    let report = &page["reports"][0];
    assert_eq!(report["messageIdHex"], *message);
    assert_eq!(report["messageAuthor"], **alice_id);
    assert_eq!(report["reporter"], **bob_id);
    assert_eq!(report["reason"], "spam");
    assert_eq!(report["explanation"], "look at this");
    assert_eq!(report["dismissed"], false);
    assert_eq!(page["nextCursor"], Value::Null);
    let missing = "00".repeat(32);
    let others = kit.reports(scope, &group_hex, Some(&missing), None, 100);
    assert!(others.await.expect("read").reports.is_empty());

    let read =
        |id: String| reported_message(scope, group_hex.clone(), id, kit.runtime(), kit.session());
    let reported = read(message.clone()).await.expect("read");
    assert_eq!(wire(reported)["plaintext"], "bad words");
    assert!(read("00".repeat(32)).await.expect("read").is_none());

    let report_id = report["reportIdHex"].as_str().expect("an id").to_owned();
    let dismiss = |scope, ids| {
        let why = "it is fine".to_owned();
        let (runtime, session) = (kit.runtime(), kit.session());
        dismiss_reports(scope, group_hex.clone(), ids, why, runtime, session)
    };
    // Limits outside 1 to 100 are brought inside.
    for limit in [0, 101] {
        let page = kit.reports(scope, &group_hex, None, None, limit).await;
        assert_eq!(page.expect("read").reports.len(), 1);
    }
    assert_eq!(code(dismiss(scope, Vec::new()).await), "Runtime");
    assert_eq!(code(dismiss(scope, vec![missing.clone()]).await), "Runtime");

    // Only an admin dismisses, and only what is there is reported.
    let bobs = kit.activate(&bob).await;
    let by_bob = dismiss(bobs, vec![report_id.clone()]).await;
    assert_eq!(code(by_bob), "Runtime");
    let nothing = kit.report(bobs, &group_hex, &missing).await;
    assert_eq!(code(nothing), "Runtime");

    // Two reports, a page of one at a time.
    let scope = kit.activate(&alice).await;
    kit.report(scope, &group_hex, &message)
        .await
        .expect("report");
    let first = kit.reports(scope, &group_hex, None, None, 1).await;
    let first = first.expect("read");
    let more = first.next_cursor.clone();
    assert!(more.is_some());
    let second = kit.reports(scope, &group_hex, None, more, 1).await;
    let second = second.expect("read");
    assert_eq!(second.reports.len(), 1);
    assert_ne!(
        first.reports[0].report_id_hex,
        second.reports[0].report_id_hex
    );

    dismiss(scope, vec![report_id.clone()])
        .await
        .expect("dismiss");
    let labels = report_dismissals(
        scope,
        group_hex.clone(),
        report_id.clone(),
        None,
        100,
        kit.runtime(),
        kit.session(),
    )
    .await
    .expect("read")
    .labels;
    assert_eq!(labels.len(), 1);
    assert_eq!(labels[0].admin, *alice_id);
    assert_eq!(labels[0].explanation, "it is fine");
    let after = kit.reports(scope, &group_hex, None, None, 100).await;
    let reports = after.expect("read").reports;
    assert_eq!(reports.len(), 2, "a dismissed one is still listed");
    for report in reports {
        assert_eq!(report.dismissed, report.report_id_hex == report_id);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_moderation_team_is_reported_to_only_where_there_is_one() {
    let (kit, account, scope) = Kit::with_account().await;
    let available = || moderation_reporting_available(kit.runtime());
    assert!(!available().await.expect("read"));
    assert_eq!(
        code(kit.to_team(scope, STRANGER).await),
        "ModerationReportingNotConfigured"
    );

    let team = kit.account().await;
    let app = kit.owner.lease().expect("lease").app.clone();
    app.set_moderation_report_config(Some(marmot_app::ModerationReportConfig {
        recipient_pubkey: team.account_id_hex,
        relays: vec![kit.relay.url().to_owned()],
    }))
    .expect("configure");
    assert!(available().await.expect("read"));
    let outcome = kit.to_team(scope, STRANGER).await.expect("report");
    assert_eq!(outcome["acceptDisposition"], "published");
    // The same report soon after is the same one.
    let again = kit.to_team(scope, STRANGER).await.expect("again");
    assert_eq!(outcome, again);
    let oneself = kit.to_team(scope, &account.account_id_hex).await;
    assert_eq!(code(oneself), "CannotReportSelf");
    let nobody = kit.to_team(scope, "nobody").await;
    assert_eq!(code(nobody), "InvalidReportedPublicKey");
}

#[tokio::test(flavor = "multi_thread")]
async fn notices_and_the_recovery_status_are_read_and_followed() {
    let (kit, _account, scope) = Kit::with_account().await;
    let notices = history_notices(scope, kit.runtime(), kit.session()).await;
    assert!(notices.expect("read").is_empty());
    let status = account_recovery_status(scope, kit.runtime(), kit.session()).await;
    assert!(status.expect("read").notices.is_empty());

    let dismiss = |id: String| dismiss_history_notice(scope, id, kit.runtime(), kit.session());
    assert_eq!(code(dismiss("not-hex".to_owned()).await), "InvalidHex");
    assert_eq!(code(dismiss("ab".repeat(23)).await), "InvalidHex");
    // One that is not current is no error: it was dismissed, or is being tried again.
    assert!(!dismiss("ab".repeat(24)).await.expect("dismiss"));

    let (sink, mut messages) = channel();
    let opened = open_recovery_status(scope, sink, kit.runtime(), kit.session(), kit.registry());
    let shown = wire(opened.await.expect("open").snapshot);
    // Nothing has lasted two seconds yet.
    assert_eq!(shown["catchingUpGroupIdsHex"], json!([]));
    assert_eq!(shown["inboxCatchingUp"], false);
    assert_eq!(shown["notices"], json!([]));

    // It ends with the runtime, as every subscription does.
    kit.owner.shut_down().await;
    while next(&mut messages).await["type"] != "ended" {}
}

#[tokio::test(flavor = "multi_thread")]
async fn coming_back_after_a_removal_raises_a_notice_that_can_be_dismissed() {
    let kit = Kit::new().await;
    let (alice, bob) = (kit.account().await, kit.account().await);
    let runtime = kit.owner.lease().expect("lease").runtime.clone();
    let (alice_id, bob_id) = (&alice.account_id_hex, &bob.account_id_hex);
    let members = std::slice::from_ref(bob_id);
    let created = runtime.create_group(alice_id, "Club", members, None).await;
    let group: GroupId = created.expect("create").operation.expect("a group");
    let group_hex = hex::encode(group.as_slice());
    until_async(|| async { runtime.accept_group_invite(bob_id, &group).await.is_ok() }).await;

    let scope = kit.activate(&bob).await;
    let (sink, mut messages) = channel();
    let opened = open_recovery_status(scope, sink, kit.runtime(), kit.session(), kit.registry());
    let opened = opened.await.expect("open");
    let sub_id = opened.sub_id;
    assert_eq!(wire(opened.snapshot)["notices"], json!([]));

    let removed = runtime.remove_members(alice_id, &group, members).await;
    removed.expect("remove");
    until(|| {
        let row = runtime.chat_list_row(bob_id, &group_hex);
        let row = row.expect("read").expect("a row");
        row.self_membership == marmot_app::SelfMembership::Removed
    })
    .await;
    let invited = runtime.invite_members(alice_id, &group, members).await;
    invited.expect("invite");

    // The events lead to a read, and the read to an update with the notice.
    let notice = loop {
        let update = next(&mut messages).await;
        assert_eq!(update["type"], "update", "{update}");
        kit.registry().acknowledge(sub_id.into());
        if let Some(notice) = update["data"]["notices"].get(0) {
            break notice.clone();
        }
    };
    assert_eq!(notice["groupIdHex"], *group_hex);
    assert_eq!(notice["cause"], "beforeRejoin");
    let listed = history_notices(scope, kit.runtime(), kit.session()).await;
    assert_eq!(wire(listed.expect("read")), json!([notice]));
    let status = account_recovery_status(scope, kit.runtime(), kit.session()).await;
    assert_eq!(wire(status.expect("read"))["notices"], json!([notice]));

    let id = notice["noticeId"].as_str().expect("an id");
    let dismiss = || dismiss_history_notice(scope, id.to_owned(), kit.runtime(), kit.session());
    assert!(dismiss().await.expect("dismiss"));
    assert!(!dismiss().await.expect("dismiss again"));
    loop {
        let update = next(&mut messages).await;
        assert_eq!(update["type"], "update", "{update}");
        kit.registry().acknowledge(sub_id.into());
        if update["data"]["notices"] == json!([]) {
            break;
        }
    }
    let listed = history_notices(scope, kit.runtime(), kit.session()).await;
    assert!(listed.expect("read").is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn the_consent_is_asked_for_kept_and_taken_back() {
    let kit = Kit::new().await;
    let read = || usage_diagnostics_settings(kit.runtime());
    let set = |enabled| set_usage_diagnostics_consent(enabled, kit.runtime());
    let status = || usage_diagnostics_status(kit.runtime());

    let asked = wire(read().await.expect("read"));
    assert_eq!(asked["decision"], "acceptanceRequired");
    assert_eq!(asked["policyRevision"], "");

    let granted = wire(set(true).await.expect("grant"));
    assert_eq!(granted["decision"], "granted");
    assert_ne!(granted["policyRevision"], "");
    assert_eq!(wire(read().await.expect("read")), granted);
    // There is nowhere to send anything to.
    let exporters = wire(status().await.expect("read"));
    assert_eq!(exporters["consent"], "granted");
    for exporter in ["telemetry", "productAnalytics"] {
        assert_ne!(exporters[exporter], "ready", "{exporter}");
    }

    let declined = wire(set(false).await.expect("decline"));
    assert_eq!(declined["decision"], "declined");
    assert_eq!(wire(read().await.expect("read")), declined);
    let exporters = wire(status().await.expect("read"));
    assert_eq!(exporters["consent"], "declined");
}

#[tokio::test(flavor = "multi_thread")]
async fn relay_lists_are_read_changed_and_never_emptied() {
    let (kit, _account, scope) = Kit::with_account().await;
    let url = kit.relay.url().to_owned();
    let lists = kit.lists(scope).await;
    assert_eq!(lists["complete"], true);
    assert_eq!(lists["missing"], json!([]));
    assert_eq!(lists["nip65"]["kind"], 10002);
    assert_eq!(lists["inbox"]["kind"], 10050);

    let defaults = default_relay_lists(kit.runtime()).await;
    assert_eq!(
        wire(defaults.expect("read")),
        json!({ "nip65": [url], "inbox": [url] })
    );

    // A second relay that nobody is at: one of the two is enough.
    let other = "ws://127.0.0.1:9";
    let changed = kit
        .nip65(scope, &[&url, " ", other, other])
        .await
        .expect("publish");
    let relays = changed["nip65"]["relays"].as_array().expect("a list");
    assert_eq!(relays.len(), 2, "{relays:?}");
    assert_eq!(kit.lists(scope).await["nip65"], changed["nip65"]);
    assert_eq!(changed["inbox"], lists["inbox"], "the other list stays");
    let changed = kit.inbox(scope, &[&url, other]).await.expect("publish");
    assert_eq!(
        changed["inbox"]["relays"].as_array().expect("a list").len(),
        2
    );

    assert_eq!(code(kit.nip65(scope, &[]).await), "Runtime");
    assert_eq!(code(kit.inbox(scope, &[" "]).await), "Runtime");
    assert_eq!(kit.lists(scope).await["inbox"], changed["inbox"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn relays_are_classified_and_their_connections_shown() {
    let (kit, _account, scope) = Kit::with_account().await;
    let url = kit.relay.url().to_owned();
    let asked = owned(&[
        "wss://relay.example/",
        "not a relay",
        "wss://relay.example/",
    ]);
    let classified = classify_relay_endpoints(asked.clone(), kit.runtime()).await;
    let classified = classified.expect("classify");
    let order: Vec<&str> = classified.iter().map(|one| one.endpoint.as_str()).collect();
    assert_eq!(order, asked, "in the order asked, repeats too");
    assert_eq!(wire(&classified[0])["policy"], "allowed");
    assert_eq!(wire(&classified[1])["policy"], "invalid");
    for host in retired_relay_hosts() {
        let asked = vec![format!("wss://{host}")];
        let answer = classify_relay_endpoints(asked, kit.runtime()).await;
        assert_eq!(wire(&answer.expect("classify")[0])["policy"], "retired");
    }

    let health = wire(relay_health(kit.runtime()).await.expect("read"));
    assert!(health["totalRelays"].is_u64());
    let rows = account_relay_liveness(scope, kit.runtime(), kit.session()).await;
    let rows = rows.expect("read");
    assert!(!rows.is_empty());

    let (sink, mut messages) = channel();
    let opened = open_relay_liveness(scope, sink, kit.runtime(), kit.session(), kit.registry());
    let opened = opened.await.expect("open");
    assert_eq!(opened.snapshot.len(), rows.len());

    // Another relay in a list is another row. Nobody is at it.
    let other = "ws://127.0.0.1:9";
    kit.nip65(scope, &[&url, other]).await.expect("publish");
    let row = loop {
        let update = next(&mut messages).await;
        assert_eq!(update["type"], "update", "{update}");
        kit.registry().acknowledge(opened.sub_id.into());
        let rows = update["data"].as_array().expect("all the rows");
        let is_other = |row: &&Value| {
            let url = row["url"].as_str().expect("an address");
            url.trim_end_matches('/') == other
        };
        if let Some(row) = rows.iter().find(is_other) {
            assert_eq!(rows.len(), opened.snapshot.len() + 1);
            break row.clone();
        }
    };
    assert!(row["status"].is_string(), "{row}");

    let reconnect =
        |url: &str| reconnect_relay(scope, url.to_owned(), kit.runtime(), kit.session());
    // Only what the lists name: nothing else is ever contacted.
    assert_eq!(code(reconnect("wss://relay.example").await), "Runtime");
    let row = wire(reconnect(&url).await.expect("reconnect"));
    assert_eq!(
        row["url"].as_str().map(|url| url.trim_end_matches('/')),
        Some(url.trim_end_matches('/'))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn key_packages_are_listed_replaced_and_deleted() {
    let (kit, account, scope) = Kit::with_account().await;
    // With post-quantum enabled (MDK v0.24.0), an account holds a current KeyPackage per active ciphersuite
    // (0x0001 and 0x0020); compare them as a sorted set rather than picking an arbitrary first row.
    let current = |packages: &[Value]| -> Vec<Value> {
        let mut current: Vec<Value> = packages
            .iter()
            .filter(|package| package["localState"] == "current")
            .cloned()
            .collect();
        current.sort_by(|a, b| {
            a["keyPackageRefHex"]
                .as_str()
                .cmp(&b["keyPackageRefHex"].as_str())
        });
        assert!(!current.is_empty(), "at least one current key package");
        current
    };
    let refs = |packages: &[Value]| -> Vec<String> {
        packages
            .iter()
            .map(|p| p["keyPackageRefHex"].as_str().expect("ref").to_owned())
            .collect()
    };
    let first = current(&kit.key_packages(scope).await);
    for pkg in &first {
        assert_eq!(pkg["accountIdHex"], *account.account_id_hex);
        assert_eq!(pkg["local"], true);
    }

    let rotated = rotate_key_package(scope, kit.runtime(), kit.session()).await;
    assert!(rotated.expect("rotate") > 0);
    let second = current(&kit.key_packages(scope).await);
    assert_ne!(refs(&second), refs(&first));

    let refreshed = refresh_account_key_packages(scope, kit.runtime(), kit.session()).await;
    let refreshed: Vec<Value> = refreshed.expect("refresh").into_iter().map(wire).collect();
    let on_relay = current(&refreshed);
    assert_eq!(refs(&on_relay), refs(&second));
    assert!(on_relay.iter().all(|pkg| pkg["relay"] == true));

    let events = account_key_package_relay_events(scope, kit.runtime(), kit.session()).await;
    let events = events.expect("read");
    let current_events: Vec<_> = events.iter().filter(|event| event.is_current).collect();
    assert!(!current_events.is_empty(), "at least one current event");
    let delete = |id: String, relays: Vec<String>| {
        delete_account_key_package(scope, id, relays, kit.runtime(), kit.session())
    };
    let bad = delete("ab".to_owned(), Vec::new()).await;
    assert_eq!(code(bad), "InvalidKeyPackageEvent");
    let bad = delete("xx".to_owned(), Vec::new()).await;
    assert_eq!(code(bad), "InvalidHex");
    let published = republish_key_package(scope, kit.runtime(), kit.session()).await;
    assert!(published.expect("publish") > 0);
    let same = current(&kit.key_packages(scope).await);
    assert_eq!(refs(&same), refs(&second));

    // One that replaces another in the same second is dated a second ahead, and a relay ignores a deletion older than the
    // event.
    let latest_created_at = current_events
        .iter()
        .map(|e| e.created_at)
        .max()
        .unwrap_or(0);
    until(|| {
        let now = std::time::UNIX_EPOCH.elapsed().expect("after 1970");
        now.as_secs() >= latest_created_at
    })
    .await;
    for event in &current_events {
        let deleted = delete(
            event.key_package_event_id.clone(),
            event.source_relays.clone(),
        )
        .await;
        assert!(deleted.expect("delete") > 0);
    }

    // What was deleted is gone, and publishing the same event again is refused. A new one is not.
    let left = account_key_package_relay_events(scope, kit.runtime(), kit.session()).await;
    let left = left.expect("read");
    for event in &current_events {
        assert!(
            left.iter()
                .all(|one| one.key_package_event_id != event.key_package_event_id)
        );
    }
    let again = republish_key_package(scope, kit.runtime(), kit.session()).await;
    assert_eq!(code(again), "Runtime");
    let rotated = rotate_key_package(scope, kit.runtime(), kit.session()).await;
    assert!(rotated.expect("rotate") > 0);
    let third = current(&kit.key_packages(scope).await);
    assert_ne!(refs(&third), refs(&second));
}

#[tokio::test(flavor = "multi_thread")]
async fn an_account_without_attachments_takes_no_space_for_them() {
    let (kit, _account, scope) = Kit::with_account().await;
    let group = || "ab".repeat(16);
    let usage = attachment_storage_usage(scope, kit.runtime(), kit.session()).await;
    let usage = usage.expect("read");
    assert_eq!(
        (
            usage.media_bytes,
            usage.legacy_bytes,
            usage.attachment_count
        ),
        (0, 0, 0)
    );
    assert!(usage.database_bytes > 0);

    let by_chat = |limit, cursor| {
        attachment_storage_by_chat(scope, limit, cursor, kit.runtime(), kit.session())
    };
    let page = by_chat(8, None).await.expect("read");
    assert!(page.chats.is_empty() && page.next_cursor.is_none());
    assert_eq!(code(by_chat(0, None).await), "Runtime");
    let cursor = ChatStorageCursor {
        bytes: 9,
        group_id_hex: group(),
    };
    assert!(
        by_chat(8, Some(cursor))
            .await
            .expect("read")
            .chats
            .is_empty()
    );

    let largest = |group: Option<String>, limit, cursor| {
        largest_retained_attachments(scope, group, limit, cursor, kit.runtime(), kit.session())
    };
    let page = largest(Some(group()), 8, None).await.expect("read");
    assert!(page.attachments.is_empty() && page.next_cursor.is_none());
    assert_eq!(code(largest(None, 257, None).await), "Runtime");
    let bad = largest(Some("zz".to_owned()), 8, None).await;
    assert_eq!(code(bad), "InvalidHex");
    let cursor = RetainedAttachmentsCursor {
        byte_count: 9,
        group_id_hex: group(),
        message_id_hex: "cd".repeat(32),
        attachment_index: 0,
    };
    let page = largest(None, 8, Some(cursor)).await.expect("read");
    assert!(page.attachments.is_empty());

    let remove =
        |group: String| remove_chat_attachments(scope, group, kit.runtime(), kit.session());
    assert_eq!(remove(group()).await.expect("remove"), 0);
    assert_eq!(code(remove("not-hex".to_owned()).await), "InvalidHex");
    let older = |group: Option<String>| {
        remove_attachments_older_than(scope, u32::MAX, group, kit.runtime(), kit.session())
    };
    assert_eq!(older(None).await.expect("remove"), 0);
    assert_eq!(older(Some(group())).await.expect("remove"), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn how_long_attachments_stay_is_kept_for_the_account() {
    let (kit, _account, scope) = Kit::with_account().await;
    let read = |scope| attachment_keep_media(scope, kit.runtime(), kit.session());
    assert_eq!(
        read(scope).await.expect("read"),
        AttachmentKeepMedia::Forever
    );
    for keep in [
        AttachmentKeepMedia::ThirtyDays,
        AttachmentKeepMedia::OneYear,
        AttachmentKeepMedia::SixMonths,
        AttachmentKeepMedia::Forever,
        AttachmentKeepMedia::ThirtyDays,
    ] {
        let removed = set_attachment_keep_media(scope, keep, kit.runtime(), kit.session()).await;
        assert_eq!(removed.expect("set"), 0);
        assert_eq!(read(scope).await.expect("read"), keep);
    }
    let other = kit.activate(&kit.account().await).await;
    assert_eq!(
        read(other).await.expect("read"),
        AttachmentKeepMedia::Forever
    );
    assert_eq!(code(read(scope).await), "scopeClosed");

    let removals =
        |cursor, limit| attachment_removals(other, cursor, limit, kit.runtime(), kit.session());
    // The first page only says where to go on from.
    let first = removals(None, 8).await.expect("read");
    assert!(first.reset_required && first.removals.is_empty());
    let second = removals(Some(first.next_cursor), 8).await.expect("read");
    assert!(!second.reset_required && second.removals.is_empty() && !second.has_more);
    assert_eq!(code(removals(None, 0).await), "Runtime");
    assert_eq!(code(removals(None, 257).await), "Runtime");
}

#[tokio::test(flavor = "multi_thread")]
async fn nothing_is_answered_while_the_runtime_is_not_open() {
    let (kit, _account, scope) = Kit::with_account().await;
    kit.owner.shut_down().await;
    let unavailable = "runtimeUnavailable";
    let runtime = || kit.runtime();
    let session = || kit.session();
    assert_eq!(code(kit.block(scope, STRANGER).await), unavailable);
    assert_eq!(code(kit.is_blocked(scope, STRANGER).await), unavailable);
    let answer = history_notices(scope, runtime(), session()).await;
    assert_eq!(code(answer), unavailable);
    assert_eq!(
        code(usage_diagnostics_settings(runtime()).await),
        unavailable
    );
    assert_eq!(code(relay_health(runtime()).await), unavailable);
    let answer = account_relay_lists(scope, runtime(), session()).await;
    assert_eq!(code(answer), unavailable);
    let answer = attachment_storage_usage(scope, runtime(), session()).await;
    assert_eq!(code(answer), unavailable);
}
