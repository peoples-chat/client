// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: the tests of crates/marmot-uniffi/src/commands/conversation_window.rs,
// subscriptions/conversation_window.rs and conversions/conversation_window/tests.rs (the cache over a real window).
//! The commands over a real runtime and a relay in this process.

use cgka_traits::{GroupId, TransportEndpoint};
use marmot_app::{AccountSetupRequest, ConversationOpenQuery, ConversationWindowSnapshot};
use pc_domain::{
    Core,
    api::conversation::{self as api, OpenWindow, deadline},
};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tauri::{
    App, Manager, State,
    ipc::{Channel, InvokeResponseBody},
    test::{MockRuntime, mock_builder, mock_context, noop_assets},
};
use tokio::sync::mpsc;

use super::{
    super::chats::command_tests::{TURN, relay},
    *,
};
use crate::{
    conversation::{ConversationCommands, ConversationDiff},
    radio::overlay::Fed,
    radio::{RadioMessage, RadioStore},
    runtime::AppRuntime,
    runtime::{
        MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    },
    scope::SessionState,
    scope::{AccountScope, ScopeAccount},
    subscriptions::{Published, SubscriptionMessage},
    subscriptions::{SubscriptionChannel, SubscriptionRegistry},
};

/// The commands for sends, drafts and read state, over the same kit.
#[path = "../messages/command_tests.rs"]
mod messages;

/// Those for edits, deletions, reactions, polls and disappearing messages.
#[path = "../mutations/command_tests.rs"]
mod mutations;

/// Those for threads.
#[path = "../conversation/threads_tests.rs"]
mod threads;

/// Those for searching messages.
#[path = "../search/command_tests.rs"]
mod search;

/// Those for reading attachments.
#[path = "../media/read/command_tests.rs"]
pub(crate) mod attachments;

/// Those for sending attachments.
#[path = "../media/write/command_tests.rs"]
mod uploads;

/// Those for forwarding attachments.
#[path = "../forward/command_tests.rs"]
mod forward;

/// Those for sticker packs and emoji sets.
#[path = "../stickers/command_tests.rs"]
mod stickers;

/// An account with one conversation, and the app's state around it.
struct Kit {
    _app_data: tempfile::TempDir,
    _relay: relay::TestRelay,
    _turn: tokio::sync::MutexGuard<'static, ()>,
    owner: AppRuntime,
    app: App<MockRuntime>,
    core: Core,
    /// How often the core said that what may be downloaded automatically changed.
    permission_told: Arc<std::sync::Mutex<usize>>,
    /// The media messages on their way the core said had changed, by their names.
    outgoing_told: Arc<std::sync::Mutex<Vec<String>>>,
    scope: Arc<AccountScope>,
    group: GroupId,
}

type Messages = mpsc::UnboundedReceiver<Value>;
type Opened = OpenedSubscription<ConversationWindowUpdate>;

impl Kit {
    async fn new(messages: usize) -> Self {
        Self::with_media_servers(messages, Vec::new()).await
    }

    /// The same where new groups have servers for attachments.
    async fn with_media_servers(messages: usize, servers: Vec<String>) -> Self {
        let turn = TURN.lock().await;
        let relay = relay::TestRelay::start().await;
        let url = relay.url().to_owned();
        let app_data = tempfile::tempdir().expect("temporary directory");
        let mut config = testing::config(vec![url.clone()], MemorySecretStore::default());
        config.deployment.new_group_media_endpoints = servers;
        let host = MarmotHost::new(Some(app_data.path().to_owned()), config);
        let owner = RuntimeOwner::new(host);
        owner.start().await.expect("start");
        let runtime = owner.lease().expect("lease").runtime.clone();
        let relays = vec![TransportEndpoint(url)];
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
        let group = runtime
            .create_group(&account.account_id_hex, "Window", &[], None)
            .await
            .expect("create a group")
            .operation
            .expect("the group");
        let app = mock_builder()
            .manage(owner.clone())
            .manage(crate::plugins::notify::LocalNotifications::default())
            .build(mock_context(noop_assets()))
            .expect("build");
        // The core, and of its state what the commands that are not in a table yet take from Tauri. A test that needs
        // another part makes its own, as before.
        let permission_told = Arc::new(std::sync::Mutex::new(0));
        let outgoing_told = Arc::new(std::sync::Mutex::new(Vec::new()));
        let (counted, outgoing) = (permission_told.clone(), outgoing_told.clone());
        let told = Arc::new(move |event: pc_domain::ports::CoreEvent| match event {
            pc_domain::ports::CoreEvent::AttachmentPermissionChanged(_) => {
                *counted.lock().expect("lock") += 1;
            }
            pc_domain::ports::CoreEvent::OutgoingMediaChanged(changed) => {
                outgoing.lock().expect("lock").push(changed.id);
            }
            _ => {}
        });
        // The folders are the test's own, as the app's are the app's: an outbox is kept in one.
        let core = Core::builder(owner.clone(), crate::commands::app::about(), told)
            .device_folder(Some(app_data.path().join("data")))
            .cache_folder(Some(app_data.path().join("cache")))
            .build();
        let session = core.session().clone();
        app.manage(session.clone());
        app.manage(core.registry().clone());
        app.manage(core.clone());
        let scope = session
            .activate(
                session.request(),
                ScopeAccount {
                    account_ref: account.label,
                    account_id_hex: account.account_id_hex,
                },
            )
            .await
            .expect("activate");
        let kit = Self {
            _app_data: app_data,
            _relay: relay,
            _turn: turn,
            owner,
            app,
            core,
            permission_told,
            outgoing_told,
            scope,
            group,
        };
        for number in 0..messages {
            kit.send(&format!("**message** {number}")).await;
        }
        kit
    }

    /// Sends a message that comes after all others. Messages have their time in seconds, and the same second says nothing
    /// about which came first.
    async fn send_later(&self, text: &str) {
        tokio::time::sleep(Duration::from_millis(1_100)).await;
        self.send(text).await;
    }

    async fn send(&self, text: &str) {
        let lease = self.owner.lease().expect("lease");
        lease
            .runtime
            .send_message(
                &self.scope.account().account_ref,
                &self.group,
                text.as_bytes().to_vec(),
            )
            .await
            .expect("send");
    }

    /// The core the commands are called with.
    fn core(&self) -> &Core {
        &self.core
    }

    fn registry(&self) -> State<'_, SubscriptionRegistry> {
        self.app.state()
    }

    /// The scope's id, as commands take it.
    fn id(&self) -> U64Text {
        self.scope.id().wire()
    }

    fn group_hex(&self) -> String {
        hex::encode(self.group.as_slice())
    }

    async fn open_in(
        &self,
        group: String,
        target: Value,
        rows: Option<u32>,
        timeout_ms: u32,
    ) -> Result<(Opened, Messages), OpenError> {
        let (sender, messages) = mpsc::unbounded_channel();
        let channel = SubscriptionChannel(Channel::<SubscriptionMessage<_>>::new(move |body| {
            if let InvokeResponseBody::Json(text) = body {
                let _ = sender.send(serde_json::from_str(&text).expect("JSON"));
            }
            Ok(())
        }));
        // Boxed: what MDK opens with is large, and a test opens many.
        let opened = Box::pin(api::open_conversation_window(
            self.core(),
            self.scope.id().wire(),
            group,
            serde_json::from_value(target).expect("a target"),
            rows,
            timeout_ms,
            Box::new(channel),
        ))
        .await?;
        Ok((opened, messages))
    }

    async fn open(
        &self,
        target: Value,
        rows: Option<u32>,
    ) -> Result<(Opened, Messages), OpenError> {
        self.open_in(self.group_hex().to_uppercase(), target, rows, 0)
            .await
    }

    /// A window that has the group's live state, and what its screen shows.
    async fn open_live(&self, target: Value, rows: u32) -> (U64Text, Messages, Screen) {
        let (opened, mut messages) = self.open(target, Some(rows)).await.expect("open");
        let mut screen = Screen::default();
        screen.apply(&serde_json::to_value(&opened.snapshot).expect("serialise"));
        while screen.state["header"]["epoch"].is_null() {
            self.next(&mut messages, &mut screen).await;
        }
        (opened.sub_id, messages, screen)
    }

    /// Puts the next update on the screen and answers it, as the front end does.
    async fn next(&self, messages: &mut Messages, screen: &mut Screen) {
        let message = tokio::time::timeout(Duration::from_secs(60), messages.recv())
            .await
            .expect("an update in time")
            .expect("a message");
        assert_eq!(message["type"], "update", "{message}");
        let sub_id: U64Text = serde_json::from_value(message["subId"].clone()).expect("an id");
        self.registry().acknowledge(sub_id.into());
        screen.apply(&message["data"]);
    }

    /// Follows the window until the screen shows what a command answered.
    async fn until(
        &self,
        messages: &mut Messages,
        screen: &mut Screen,
        answer: Result<ConversationWindowRevision, CommandError>,
    ) {
        let wanted = answer.expect("the command").sequence.0;
        while screen.sequence() < wanted {
            self.next(messages, screen).await;
        }
    }

    async fn page(
        &self,
        id: U64Text,
        revision: ConversationWindowRevision,
        direction: ConversationPageDirection,
        count: u32,
    ) -> Result<ConversationWindowRevision, CommandError> {
        api::page_conversation_window(self.core(), id, revision, direction, count, 0).await
    }

    async fn anchor(
        &self,
        id: U64Text,
        revision: ConversationWindowRevision,
        message: &str,
    ) -> Result<ConversationWindowRevision, CommandError> {
        api::set_conversation_window_anchor(self.core(), id, revision, message.to_owned(), 0).await
    }

    async fn latest(
        &self,
        id: U64Text,
        revision: ConversationWindowRevision,
    ) -> Result<ConversationWindowRevision, CommandError> {
        api::return_conversation_window_to_latest(self.core(), id, revision, 0).await
    }

    async fn jump(
        &self,
        id: U64Text,
        revision: ConversationWindowRevision,
        message: &str,
    ) -> Result<ConversationWindowRevision, CommandError> {
        api::jump_conversation_window_to_message(self.core(), id, revision, message.to_owned(), 0)
            .await
    }
}

/// What a front end that puts the differences together shows.
#[derive(Default)]
struct Screen {
    state: Value,
    rows: std::collections::BTreeMap<String, Value>,
    identities: std::collections::BTreeMap<String, Value>,
}

impl Screen {
    fn apply(&mut self, update: &Value) {
        let list = |name: &str| update[name].as_array().expect("a list").clone();
        let text = |value: &Value| value.as_str().expect("text").to_owned();
        for id in list("removed") {
            assert!(self.rows.remove(&text(&id)).is_some(), "it was there");
        }
        for row in list("upserts") {
            self.rows
                .insert(text(&row["timeline"]["messageIdHex"]), row);
        }
        for id in list("identitiesRemoved") {
            assert!(self.identities.remove(&text(&id)).is_some());
        }
        for identity in list("identityUpserts") {
            self.identities
                .insert(text(&identity["accountIdHex"]), identity);
        }
        self.state = update.clone();
        assert_eq!(self.order().len(), self.rows.len());
        for id in self.order() {
            let sender = &self.rows[&id]["references"]["sender"];
            if let Some(sender) = sender.as_str() {
                assert!(self.identities.contains_key(sender), "everyone is there");
            }
        }
    }

    fn order(&self) -> Vec<String> {
        serde_json::from_value(self.state["order"].clone()).expect("ids")
    }

    fn texts(&self) -> Vec<String> {
        self.order()
            .iter()
            .map(|id| {
                self.rows[id]["timeline"]["plaintext"]
                    .as_str()
                    .expect("text")
                    .to_owned()
            })
            .collect()
    }

    fn upserts(&self) -> usize {
        self.state["upserts"].as_array().expect("a list").len()
    }

    fn revision(&self) -> ConversationWindowRevision {
        serde_json::from_value(self.state["revision"].clone()).expect("a revision")
    }

    fn sequence(&self) -> u64 {
        self.revision().sequence.0
    }

    /// The message the window is around, and how it came to be.
    fn anchor(&self) -> (String, String) {
        let index = self.state["anchor"]["index"].as_u64().expect("an index");
        let kind = self.state["anchor"]["kind"].as_str().expect("a kind");
        (kind.to_owned(), self.order()[index as usize].clone())
    }
}

fn latest() -> Value {
    json!({ "type": "latest" })
}

fn automatic() -> Value {
    json!({ "type": "automatic" })
}

fn message(id: &str) -> Value {
    json!({ "type": "message", "messageIdHex": id })
}

fn code<T>(result: Result<T, impl serde::Serialize>) -> Value {
    let error = result.err().expect("refused");
    serde_json::to_value(error).expect("serialise")["code"].clone()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_window_shows_the_local_state_first_and_then_the_groups() {
    let kit = Kit::new(3).await;
    let (opened, mut messages) = kit.open(latest(), Some(2)).await.expect("open");
    let first = serde_json::to_value(&opened.snapshot).expect("serialise");
    assert_eq!(first["header"]["epoch"], Value::Null);
    assert_eq!(first["header"]["capabilities"]["canSend"], false);
    assert_eq!(first["anchor"], json!({ "kind": "latest", "index": 1 }));
    assert_eq!(first["hasMoreBefore"], true);
    assert_eq!(first["hasMoreAfter"], false);
    assert_eq!(first["pendingConfirmation"], false);
    assert_eq!(first["draft"], json!({ "revision": "1", "draft": null }));
    assert!(
        first["identityUpserts"]
            .as_array()
            .is_some_and(|all| !all.is_empty())
    );
    let row = &first["upserts"][1];
    let text = row["timeline"]["plaintext"].as_str().expect("text");
    assert!(text.starts_with("**message** "));
    assert_eq!(
        row["timeline"]["contentTokens"]["blocks"][0]["inlines"][0]["type"],
        "strong"
    );
    assert_eq!(row["timeline"]["tags"], json!([]));
    assert_eq!(row["references"]["reactions"]["totalCount"], 0);

    let mut screen = Screen::default();
    screen.apply(&first);
    let texts = screen.texts();
    while screen.state["header"]["epoch"].is_null() {
        kit.next(&mut messages, &mut screen).await;
    }
    assert!(screen.state["header"]["epoch"].is_string(), "exact as text");
    let capabilities = &screen.state["header"]["capabilities"];
    assert_eq!(capabilities["canSend"], true);
    assert_eq!(capabilities["participation"], "active");
    assert_eq!(screen.upserts(), 0, "no row changed");
    assert_eq!(screen.state["identityUpserts"], json!([]));
    assert_eq!(screen.texts(), texts);
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_window_pages_anchors_jumps_and_returns() {
    let kit = Kit::new(6).await;
    let (id, mut messages, mut screen) = kit.open_live(latest(), 2).await;
    let before = screen.revision();

    let answer = kit
        .page(id, before.clone(), ConversationPageDirection::Older, 2)
        .await;
    kit.until(&mut messages, &mut screen, answer).await;
    assert_eq!(screen.order().len(), 4);
    assert_eq!(screen.upserts(), 2, "only the new rows");
    assert_eq!(screen.revision().generation, before.generation);
    assert_eq!(
        code(kit.latest(id, before).await),
        "ConversationWindowStale"
    );

    let oldest = screen.order()[0].clone();
    let answer = kit
        .anchor(id, screen.revision(), &oldest.to_uppercase())
        .await;
    kit.until(&mut messages, &mut screen, answer).await;
    assert_eq!(screen.anchor(), ("retained".to_owned(), oldest.clone()));
    assert_eq!(screen.upserts(), 0);

    let answer = kit.jump(id, screen.revision(), &oldest).await;
    kit.until(&mut messages, &mut screen, answer).await;
    assert_eq!(screen.anchor(), ("message".to_owned(), oldest.clone()));
    assert_eq!(screen.state["hasMoreBefore"], true);

    // It stays there when a message comes, and says that there is more.
    let shown = screen.order();
    kit.send_later("later").await;
    while screen.state["hasMoreAfter"] == false {
        kit.next(&mut messages, &mut screen).await;
    }
    assert_eq!(screen.order()[0], shown[0]);

    let answer = kit.latest(id, screen.revision()).await;
    kit.until(&mut messages, &mut screen, answer).await;
    assert_eq!(screen.anchor().0, "latest");
    assert_eq!(screen.texts().last().map(String::as_str), Some("later"));

    // Following the latest again, it shows what comes.
    kit.send_later("latest").await;
    while screen.texts().last().map(String::as_str) != Some("latest") {
        kit.next(&mut messages, &mut screen).await;
    }
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn bad_commands_are_refused_and_leave_the_window_as_it_is() {
    let kit = Kit::new(3).await;
    let (id, mut messages, mut screen) = kit.open_live(latest(), 2).await;
    let now = screen.revision();
    let newest = screen.order()[1].clone();

    for count in [0, 201] {
        let refused = kit
            .page(id, now.clone(), ConversationPageDirection::Newer, count)
            .await;
        assert_eq!(code(refused), "ConversationWindowInvalidLimit");
    }
    let missing = "00".repeat(32);
    assert_eq!(
        code(kit.anchor(id, now.clone(), &missing).await),
        "ConversationWindowAnchorOutside"
    );
    assert_eq!(
        code(kit.jump(id, now.clone(), &missing).await),
        "ConversationWindowMessageNotRetained"
    );
    for bad in [" ", ""] {
        assert_eq!(
            code(kit.anchor(id, now.clone(), bad).await),
            "ConversationWindowInvalidTarget"
        );
        assert_eq!(
            code(kit.jump(id, now.clone(), bad).await),
            "ConversationWindowInvalidTarget"
        );
    }
    for bad in ["zz", "abcd"] {
        assert_eq!(code(kit.anchor(id, now.clone(), bad).await), "InvalidHex");
        assert_eq!(code(kit.jump(id, now.clone(), bad).await), "InvalidHex");
    }
    let mut other = now.clone();
    other.generation.push('x');
    assert_eq!(
        code(kit.latest(id, other.clone()).await),
        "ConversationWindowWrongGeneration"
    );
    // What the command names is looked at after which window it is for.
    assert_eq!(
        code(kit.jump(id, other.clone(), "zz").await),
        "ConversationWindowWrongGeneration"
    );
    let mut ahead = now.clone();
    ahead.sequence.0 += 1;
    assert_eq!(code(kit.latest(id, ahead).await), "ConversationWindowStale");

    // The old revision still works.
    let answer = kit.jump(id, now, &newest).await;
    kit.until(&mut messages, &mut screen, answer).await;
    assert_eq!(screen.anchor(), ("message".to_owned(), newest.clone()));

    kit.registry().close(id.into()).await;
    let now = screen.revision();
    for closed in [
        kit.latest(id, now.clone()).await,
        kit.anchor(id, other, "zz").await,
        kit.jump(id, now.clone(), "zz").await,
        kit.page(id, now, ConversationPageDirection::Older, 0).await,
    ] {
        assert_eq!(code(closed), "ConversationWindowClosed");
    }
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_window_opens_where_it_is_asked_to() {
    let kit = Kit::new(6).await;
    let (opened, _messages) = kit.open(latest(), None).await.expect("open");
    let order = opened.snapshot.order;
    assert!(order.len() >= 6, "50 rows when none are asked for");
    let target = order[order.len() - 4].clone();

    let (opened, _messages) = kit
        .open(message(&target.to_uppercase()), Some(2))
        .await
        .expect("open");
    let mut screen = Screen::default();
    screen.apply(&serde_json::to_value(&opened.snapshot).expect("serialise"));
    assert_eq!(screen.anchor(), ("message".to_owned(), target));
    assert_eq!(screen.order().len(), 2);
    assert_eq!(screen.state["hasMoreAfter"], true);

    // Own messages are never unread.
    let (opened, _messages) = kit.open(automatic(), Some(2)).await.expect("open");
    let mut screen = Screen::default();
    screen.apply(&serde_json::to_value(&opened.snapshot).expect("serialise"));
    assert_eq!(screen.anchor().0, "latest");

    for (target, expected) in [
        (
            message(&"00".repeat(32)),
            "ConversationWindowMessageNotRetained",
        ),
        (message(" "), "ConversationWindowInvalidTarget"),
        (message("zz"), "InvalidHex"),
    ] {
        assert_eq!(code(kit.open(target, Some(2)).await), expected);
    }
    for rows in [0, 201] {
        assert_eq!(
            code(kit.open(latest(), Some(rows)).await),
            "ConversationWindowInvalidLimit"
        );
    }
    for group in ["zz", ""] {
        let refused = kit.open_in(group.to_owned(), latest(), None, 0).await;
        assert_eq!(code(refused), "InvalidHex");
    }
    let unknown = kit.open_in("abcd".to_owned(), latest(), None, 0).await;
    assert!(unknown.is_err(), "no such conversation");

    kit.app.state::<SessionState>().deactivate().await;
    assert_eq!(code(kit.open(latest(), None).await), "scopeClosed");
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_draft_comes_with_the_window_and_its_revision_stays_in_rust() {
    let kit = Kit::new(1).await;
    let (_, mut messages, mut screen) = kit.open_live(latest(), 2).await;
    let first: U64Text =
        serde_json::from_value(screen.state["draft"]["revision"].clone()).expect("text");
    let revision = kit.scope.drafts().get(first).expect("the shown revision");
    let lease = kit.owner.lease().expect("lease");
    lease
        .app
        .save_message_draft_if_revision(
            &kit.scope.account().account_ref,
            &revision,
            "unsent",
            None,
            vec![],
        )
        .expect("save with the revision the window has");
    drop(lease);
    while screen.state["draft"]["draft"].is_null() {
        kit.next(&mut messages, &mut screen).await;
    }
    assert_eq!(screen.state["draft"]["draft"]["content"], "unsent");
    assert_eq!(
        screen.state["draft"]["draft"]["groupIdHex"],
        kit.group_hex()
    );
    assert_eq!(screen.upserts(), 0);
    let second: U64Text =
        serde_json::from_value(screen.state["draft"]["revision"].clone()).expect("text");
    assert_ne!(first, second);
    let current = kit.scope.drafts().get(second).expect("the shown revision");
    assert!(current != revision);
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn only_what_changed_is_sent_and_every_part_counts() {
    let kit = Kit::new(3).await;
    let lease = kit.owner.lease().expect("lease");
    let window = async |limit| {
        lease
            .runtime
            .open_conversation_window(
                &kit.scope.account().account_ref,
                &kit.group,
                ConversationOpenQuery {
                    target: marmot_app::ConversationOpenTarget::Latest,
                    limit,
                },
            )
            .await
            .expect("open")
    };
    let mut snapshot = window(3).await.snapshot.clone();
    let mut diff = ConversationDiff::default();
    let all = diff.update(snapshot.clone());
    assert_eq!((all.order.len(), all.upserts.len()), (3, 3));
    let people = all.identity_upserts.len();
    assert!(people > 0);

    snapshot.presentation.header.archived = true;
    snapshot.read_state.manually_marked_unread = true;
    let update = diff.update(snapshot.clone());
    assert!(update.header.archived && update.read_state.manually_marked_unread);
    assert!(update.upserts.is_empty() && update.identity_upserts.is_empty());
    assert_eq!(update.order, all.order);

    snapshot.presentation.messages[1].reactions.total_count += 1;
    let update = diff.update(snapshot.clone());
    assert_eq!(update.upserts.len(), 1);
    assert_eq!(update.upserts[0].timeline.message_id_hex, all.order[1]);
    assert_eq!(update.upserts[0].references.reactions.total_count, 1);

    let name = snapshot.presentation.identities.values_mut().next();
    name.expect("a person").display_name = "new name".into();
    let update = diff.update(snapshot.clone());
    assert_eq!(update.identity_upserts.len(), 1);
    assert_eq!(update.identity_upserts[0].display_name, "new name");
    assert!(update.upserts.is_empty());

    let small = diff.update(window(1).await.snapshot.clone());
    assert_eq!(small.order, all.order[2..]);
    let mut removed = all.order[..2].to_vec();
    removed.sort_unstable();
    assert_eq!(small.removed, removed);
    let back = diff.update(snapshot.clone());
    assert_eq!(
        back.upserts.len(),
        3 - usize::from(small.upserts.is_empty())
    );

    snapshot.presentation.identities.clear();
    let update = diff.update(snapshot);
    assert_eq!(update.identities_removed.len(), people);
    assert_eq!(format!("{update:?}"), "ConversationWindowUpdate { .. }");
    drop(lease);
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn closing_ends_a_command_that_waits_and_nothing_is_sent_after_it() {
    let kit = Kit::new(1).await;
    let (id, mut messages, screen) = kit.open_live(latest(), 2).await;
    let handle = kit
        .registry()
        .handle::<ConversationCommands, Fed<ConversationWindowSnapshot>>(id.into())
        .expect("open");
    let snapshot = handle
        .commands()
        .window
        .return_to_latest(&handle.commands().revision(screen.revision()).expect("ours"))
        .await
        .expect("a window");
    let open = OpenWindow::find(&kit.registry(), id, screen.revision()).expect("open");
    let waiting = open.run(0, |_, _| std::future::pending());
    let (answer, ()) = tokio::join!(waiting, async {
        kit.registry().close(id.into()).await;
    });
    assert_eq!(code(answer), "ConversationWindowClosed");
    while messages.try_recv().is_ok() {}
    assert_eq!(handle.publish(Fed::Native(snapshot)), Published::Closed);
    assert!(messages.try_recv().is_err());
    kit.owner.shut_down().await;
}

/// A received radio message MDK doesn't have is a row of the window among MDK's, by its sender's time, and unread. A command
/// about it names MDK's row before it; reading it reads it and what MDK has before it, and the window is sent again
/// (#1030).
#[tokio::test(flavor = "multi_thread")]
async fn a_radio_row_lies_over_the_window_and_is_read_like_the_others() {
    let kit = Kit::new(2).await;
    let id = "ab".repeat(32);
    let sent_at = (crate::radio::scope::now_seconds() + 5) * 1000;
    {
        let lease = kit.owner.lease().expect("lease");
        let account = &kit.scope.account().account_id_hex;
        let store = RadioStore::open_for_account(&lease.home, account).expect("a store");
        let message = RadioMessage {
            chat_id: kit.group_hex(),
            id: id.clone(),
            outgoing: false,
            sender: "cd".repeat(32),
            text: Some("By radio".to_owned()),
            sent_at,
            key_number: Some(1),
            counter: Some(0),
            kept_at: sent_at + 1_500,
            deleted: false,
            expires_at: None,
            expired: false,
            ack: None,
            retry_acks: Vec::new(),
            confirmed: false,
            confirm_by: None,
            timed_out: false,
            read: false,
            hops: Some(2),
            snr_quarter_db: Some(38),
            confirmed_at: None,
        };
        assert!(store.add_message(message).expect("kept"));
    }
    let (sub, mut messages, mut screen) = kit.open_live(latest(), 10).await;
    // MDK's two were sent within one second, which says nothing about their order.
    let mut texts = screen.texts();
    assert_eq!(texts.pop().as_deref(), Some("By radio"), "the newest");
    texts.sort();
    assert_eq!(texts, ["**message** 0", "**message** 1"]);
    let row = &screen.rows[&id];
    assert_eq!(row["radio"]["outgoing"], false);
    // What the message details show of how it came (#1081): when this device kept it, the hops and the last hop's SNR.
    assert_eq!(row["radio"]["receivedAtMs"], sent_at + 1_500);
    assert_eq!(row["radio"]["hops"], 2);
    assert_eq!(row["radio"]["snrQuarterDb"], 38);
    assert_eq!(row["timeline"]["direction"], "received");
    assert_eq!(row["timeline"]["timelineAt"], sent_at / 1000);
    assert!(
        row["references"]["sender"].is_null(),
        "nobody the window knows"
    );
    let mdk_row = &screen.rows[&screen.order()[1]];
    assert!(
        mdk_row["radio"].is_null(),
        "MDK's own rows have no radio mark"
    );
    assert_eq!(screen.state["readState"]["unreadCount"], 1);
    assert_eq!(screen.state["readState"]["firstUnreadMessageIdHex"], id);
    let (kind, anchored) = screen.anchor();
    assert_eq!(
        (kind.as_str(), anchored.as_str()),
        ("latest", screen.order()[1].as_str())
    );

    // Anchoring on the radio row anchors on MDK's row before it.
    let answer = kit.anchor(sub, screen.revision(), &id).await;
    kit.until(&mut messages, &mut screen, answer).await;
    assert_eq!(screen.anchor().1, screen.order()[1]);

    // Reading it.
    let row = kit.mark_read(kit.group_hex(), &id).await.expect("read");
    assert_eq!(row["unreadCount"], 0);
    while screen.state["readState"]["unreadCount"] != 0 {
        kit.next(&mut messages, &mut screen).await;
    }
    assert_eq!(
        screen.order().last(),
        Some(&id),
        "still there, until its relay copy comes"
    );
    kit.owner.shut_down().await;
}

#[tokio::test(start_paused = true)]
async fn deadlines_are_thirty_seconds_or_what_was_asked_for() {
    for (asked, expected) in [(0, 30_000), (25, 25)] {
        let start = tokio::time::Instant::now();
        let answer = deadline::<()>(asked, std::future::pending()).await;
        assert_eq!(code(answer), "ConversationWindowTimedOut");
        assert_eq!(start.elapsed(), Duration::from_millis(expected));
    }
    let answer = deadline(25, async { Ok(7) }).await.expect("in time");
    assert_eq!(answer, 7);
}
