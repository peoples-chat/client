// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: the tests of crates/marmot-uniffi/src/commands/chat_window.rs and
// chat_list.rs, and whitenoise-mac/whitenoise-macTests/ChatListTests.swift (windows).
//! The commands over a real runtime and a relay in this process.

use std::{sync::Arc, time::Duration};

use cgka_traits::TransportEndpoint;
use marmot_app::{AccountSetupRequest, AppError};
use serde_json::{Value, json};
use tokio::sync::mpsc;

use super::*;
use crate::{
    Core,
    api::app::AppInfo,
    chats::list::{ChatAction, EpochMs, RowOffer},
    ids::group_id_from_hex,
    runtime::{
        AppRuntime, MarmotHost, RuntimeOwner, RuntimePhase,
        testing::{self, MemorySecretStore},
    },
    scope::{AccountScope, ScopeAccount, SessionState},
    subscriptions::{MessageSink, SubscriptionMessage, SubscriptionRegistry},
};

/// The relay of the two-client tests, under the name the command tests have for it.
pub(in crate::api) mod relay {
    pub use pc_testkit::two_clients::TestRelay;
}

/// As `accounts::testing::TURN`: for plain `cargo test`. Nobody waits when each test is its own process.
pub(in crate::api) static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// What a test's core says its build is.
pub(in crate::api) fn about() -> AppInfo {
    AppInfo {
        version: "0.0.0".to_owned(),
        mdk_version: "0.0.0".to_owned(),
        mdk_commit: "test".to_owned(),
    }
}

/// A core over a runtime that tells nobody what happens.
pub(in crate::api) fn core(owner: &AppRuntime) -> Core {
    let told = Arc::new(|_: crate::ports::CoreEvent| {});
    Core::builder(owner.clone(), about(), told).build()
}

/// Where a test's subscription sends: every message as the JSON the page gets.
pub(in crate::api) struct Sent(pub(in crate::api) mpsc::UnboundedSender<Value>);

impl<T: serde::Serialize + Send + 'static> MessageSink<T> for Sent {
    fn send(&self, message: SubscriptionMessage<T>) -> bool {
        let _ = self.0.send(serde_json::to_value(message).expect("JSON"));
        true
    }
}

/// A core over a runtime that was never opened, for the commands that ask nothing of it.
pub(in crate::api) fn unopened_core() -> Core {
    let config = testing::config(Vec::new(), MemorySecretStore::default());
    core(&RuntimeOwner::new(MarmotHost::new(None, config)))
}

/// An account with local groups, and the core around it.
struct Kit {
    _app_data: tempfile::TempDir,
    relay: relay::TestRelay,
    _turn: tokio::sync::MutexGuard<'static, ()>,
    owner: AppRuntime,
    core: Core,
    scope: Arc<AccountScope>,
}

type Messages = mpsc::UnboundedReceiver<Value>;

impl Kit {
    async fn new(groups: &[&str]) -> Self {
        let turn = TURN.lock().await;
        let relay = relay::TestRelay::start().await;
        let url = relay.url().to_owned();
        let app_data = tempfile::tempdir().expect("temporary directory");
        let owner = RuntimeOwner::new(MarmotHost::new(
            Some(app_data.path().to_owned()),
            testing::config(vec![url.clone()], MemorySecretStore::default()),
        ));
        owner.start().await.expect("start");
        let runtime = owner.lease().expect("lease").runtime.clone();
        let account = runtime
            .create_identity(account_setup(&url))
            .await
            .expect("create an account")
            .account;
        for name in groups {
            runtime
                .create_group(&account.account_id_hex, name, &[], None)
                .await
                .expect("create a group");
        }
        let core = core(&owner);
        let session = core.session();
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
        Self {
            _app_data: app_data,
            relay,
            _turn: turn,
            owner,
            core,
            scope,
        }
    }

    fn scope(&self) -> U64Text {
        self.scope.id().wire()
    }

    fn core(&self) -> &Core {
        &self.core
    }

    async fn open(
        &self,
        query: Value,
        rows: Option<u32>,
    ) -> Result<(OpenedSubscription<ChatListWindowUpdate>, Messages), OpenError> {
        let (sender, messages) = mpsc::unbounded_channel();
        let channel = Sent(sender);
        let opened = open_chat_list_window(
            self.core(),
            self.scope(),
            parse(query),
            rows,
            Box::new(channel),
        )
        .await?;
        Ok((opened, messages))
    }

    async fn ids(&self, query: Value) -> Result<Vec<String>, OpenError> {
        chat_list_ids(self.core(), self.scope(), parse(query)).await
    }

    async fn pin(&self, id: &str, pinned: bool) -> Result<ChatPinState, OpenError> {
        set_chat_pinned(self.core(), self.scope(), id.to_owned(), pinned).await
    }

    async fn archive(&self, id: &str, archived: bool) -> Result<(), OpenError> {
        set_group_archived(self.core(), self.scope(), id.to_owned(), archived).await
    }

    async fn mark_unread(&self, id: &str, unread: bool) -> Result<Option<ChatListRow>, OpenError> {
        set_chat_manually_unread(self.core(), self.scope(), id.to_owned(), unread).await
    }

    async fn initialize(&self, id: &str) -> Result<Option<ChatListRow>, OpenError> {
        initialize_chat_read_state(self.core(), self.scope(), id.to_owned()).await
    }

    /// The next update that `wanted` accepts. Every one is answered, as the front end does.
    async fn until(&self, messages: &mut Messages, wanted: impl Fn(&Value) -> bool) -> Value {
        tokio::time::timeout(Duration::from_secs(60), async {
            loop {
                let message = messages.recv().await.expect("a message");
                assert_eq!(message["type"], "update", "{message}");
                let sub_id: U64Text =
                    serde_json::from_value(message["subId"].clone()).expect("an id");
                self.core.registry().acknowledge(sub_id.into());
                if wanted(&message["data"]) {
                    return message["data"].clone();
                }
            }
        })
        .await
        .expect("the update in time")
    }
}

fn account_setup(relay: &str) -> AccountSetupRequest {
    let relays = vec![TransportEndpoint(relay.to_owned())];
    AccountSetupRequest {
        default_relays: relays.clone(),
        bootstrap_relays: relays.clone(),
        inbox_relays: relays,
        publish_missing_relay_lists: true,
        publish_initial_key_package: true,
        ..Default::default()
    }
}

/// Polls until it is true: neither a returned call nor a pause proves that a message arrived.
async fn eventually(stage: &str, mut ready: impl FnMut() -> bool) {
    let waited = tokio::time::timeout(Duration::from_secs(60), async {
        while !ready() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    });
    assert!(waited.await.is_ok(), "timed out: {stage}");
}

fn parse(query: Value) -> ChatListViewQuery {
    serde_json::from_value(query).expect("a query")
}

fn view(view: &str) -> Value {
    json!({ "view": view, "filter": [] })
}

fn code<T>(result: Result<T, impl serde::Serialize>) -> Value {
    let error = result.err().expect("refused");
    serde_json::to_value(error).expect("serialise")["code"].clone()
}

fn upsert<'a>(update: &'a Value, id: &str) -> Option<&'a Value> {
    update["upserts"]
        .as_array()
        .expect("upserts")
        .iter()
        .find(|row| row["row"]["groupIdHex"] == id)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_window_pages_keeps_its_anchor_and_sends_what_changed() {
    let kit = Kit::new(&["One", "Two", "Three"]).await;
    for rows in [0, 101] {
        let refused = kit.open(view("chats"), Some(rows)).await;
        assert_eq!(code(refused), "ChatWindowInvalidLimit");
    }
    let (opened, mut messages) = kit.open(view("chats"), Some(1)).await.expect("open");
    let first = opened.snapshot;
    assert_eq!(first.upserts.len(), 1);
    assert!(first.has_more_after && !first.has_more_before);
    assert_eq!(first.upserts[0].row.group_id_hex, first.order[0]);

    let page = page_chat_list_window(
        kit.core(),
        opened.sub_id,
        first.sequence,
        ChatListPageDirection::Forward,
        1,
    )
    .await
    .expect("page");
    let update = kit
        .until(&mut messages, |data| data["sequence"] == page.to_string())
        .await;
    assert_eq!(update["order"].as_array().expect("order").len(), 2);
    assert_eq!(update["order"][0], first.order[0].as_str());
    assert_eq!(
        update["subscriptionGeneration"],
        first.subscription_generation.as_str()
    );

    let stale = page_chat_list_window(
        kit.core(),
        opened.sub_id,
        first.sequence,
        ChatListPageDirection::Forward,
        1,
    )
    .await;
    assert_eq!(code(stale), "ChatWindowStale");
    for count in [0, 101] {
        let refused = page_chat_list_window(
            kit.core(),
            opened.sub_id,
            page,
            ChatListPageDirection::Forward,
            count,
        )
        .await;
        assert_eq!(code(refused), "ChatWindowInvalidLimit");
    }
    let outside = set_chat_list_window_anchor(kit.core(), opened.sub_id, page, "abcd".into()).await;
    assert_eq!(code(outside), "ChatWindowAnchorOutside");
    let bad = set_chat_list_window_anchor(kit.core(), opened.sub_id, page, "zz".into()).await;
    assert_eq!(code(bad), "InvalidHex");

    let anchor = update["order"][1].as_str().expect("an id").to_owned();
    let anchored =
        set_chat_list_window_anchor(kit.core(), opened.sub_id, page, anchor.to_uppercase())
            .await
            .expect("anchor");
    let update = kit
        .until(&mut messages, |data| {
            data["sequence"] == anchored.to_string()
        })
        .await;
    assert_eq!(
        update["anchor"],
        json!({ "type": "retained", "groupIdHex": anchor, "index": 1 })
    );
    assert!(upsert(&update, &anchor).is_none(), "the row did not change");

    kit.archive(&anchor, true).await.expect("archive");
    let update = kit
        .until(&mut messages, |data| data["anchor"]["type"] == "recovered")
        .await;
    assert!(
        update["removed"]
            .as_array()
            .expect("removed")
            .contains(&json!(anchor))
    );
    let index = update["anchor"]["index"].as_u64().expect("an index") as usize;
    assert_eq!(update["order"][index], update["anchor"]["groupIdHex"]);

    let latest: U64Text = serde_json::from_value(update["sequence"].clone()).expect("text");
    let top = return_chat_list_window_to_top(kit.core(), opened.sub_id, latest)
        .await
        .expect("top");
    let update = kit
        .until(&mut messages, |data| data["sequence"] == top.to_string())
        .await;
    assert_eq!(update["anchor"], json!({ "type": "top" }));

    kit.core.registry().close(opened.sub_id.into()).await;
    let closed = return_chat_list_window_to_top(kit.core(), opened.sub_id, top).await;
    assert_eq!(code(closed), "ChatWindowClosed");
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn each_view_has_its_chats_and_marks_reach_the_open_window() {
    let kit = Kit::new(&["One", "Two"]).await;
    let (opened, mut messages) = kit.open(view("chats"), None).await.expect("open");
    let (first, second) = (
        opened.snapshot.order[0].clone(),
        opened.snapshot.order[1].clone(),
    );

    let row = kit.mark_unread(&first, true).await.expect("mark");
    assert!(row.expect("the row").manually_marked_unread);
    let update = kit
        .until(&mut messages, |data| upsert(data, &first).is_some())
        .await;
    let shown = upsert(&update, &first).expect("the row");
    assert_eq!(shown["row"]["manuallyMarkedUnread"], true);
    assert_eq!(shown["actions"]["canMarkRead"], true);
    assert!(upsert(&update, &second).is_none(), "only what changed");

    kit.archive(&second, true).await.expect("archive");
    kit.until(&mut messages, |data| data["removed"] == json!([second]))
        .await;
    for (name, expected) in [
        ("chats", vec![first.clone()]),
        ("unread", vec![first.clone()]),
        ("archived", vec![second.clone()]),
        ("left", vec![]),
    ] {
        let (opened, _messages) = kit.open(view(name), None).await.expect("open");
        assert_eq!(opened.snapshot.order, expected, "{name}");
        assert_eq!(kit.ids(view(name)).await.expect("ids"), expected, "{name}");
    }
    let row = kit.mark_unread(&first, false).await.expect("mark");
    assert!(!row.expect("the row").manually_marked_unread);
    assert!(kit.ids(view("unread")).await.expect("ids").is_empty());
    kit.archive(&second, false).await.expect("restore");
    assert_eq!(kit.ids(view("chats")).await.expect("ids").len(), 2);

    for id in ["zz", ""] {
        assert_eq!(code(kit.mark_unread(id, true).await), "InvalidHex");
        assert_eq!(code(kit.initialize(id).await), "InvalidHex");
        assert_eq!(code(kit.archive(id, true).await), "InvalidHex");
    }
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_note_to_self_is_marked_in_a_row_and_in_a_window() {
    let kit = Kit::new(&[crate::chats::list::notes::NOTE_TO_SELF_NAME, "Climbing"]).await;
    let ids = kit.ids(view("chats")).await.expect("ids");
    let mut marks = Vec::new();
    for id in &ids {
        // The row alone reads its members.
        let row = presented_chat_list_row(kit.core(), kit.scope(), id.clone())
            .await
            .expect("read")
            .expect("the row");
        marks.push((row.row.group_name.clone(), row.note_to_self));
    }
    marks.sort();
    assert_eq!(
        marks,
        [
            ("Climbing".to_owned(), false),
            ("Note to self".to_owned(), true)
        ]
    );
    let (opened, _messages) = kit.open(view("chats"), None).await.expect("open");
    let mut shown: Vec<(String, bool)> = opened
        .snapshot
        .upserts
        .iter()
        .map(|row| (row.row.group_name.clone(), row.note_to_self))
        .collect();
    shown.sort();
    assert_eq!(shown, marks);
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_window_marks_the_note_to_self_in_its_first_state() {
    let kit = Kit::new(&[crate::chats::list::notes::NOTE_TO_SELF_NAME]).await;
    let (opened, _messages) = kit.open(view("chats"), None).await.expect("open");
    assert!(opened.snapshot.upserts[0].note_to_self);
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_chat_the_account_does_not_have_is_none_or_refused() {
    let kit = Kit::new(&["One"]).await;
    let id = kit.ids(view("chats")).await.expect("ids")[0].clone();
    let row = kit
        .initialize(&id.to_uppercase())
        .await
        .expect("initialise");
    assert_eq!(row.expect("the row").group_id_hex, id);

    let unknown = || "abcd".to_owned();
    for unread in [true, false] {
        let row = kit.mark_unread("abcd", unread).await.expect("mark");
        assert!(row.is_none());
    }
    assert!(kit.initialize("abcd").await.expect("initialise").is_none());

    assert_eq!(code(kit.pin("abcd", true).await), "UnknownGroup");
    assert_eq!(code(kit.archive("abcd", true).await), "UnknownGroup");
    let muted = set_chat_muted(kit.core(), kit.scope(), unknown(), MuteDuration::OneHour).await;
    assert_eq!(code(muted), "UnknownGroup");
    let unmuted = clear_chat_muted(kit.core(), kit.scope(), unknown()).await;
    assert_eq!(code(unmuted), "UnknownGroup");
    let settings = chat_notification_settings(kit.core(), kit.scope(), unknown()).await;
    assert_eq!(code(settings), "UnknownGroup");
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn only_what_comes_after_the_read_state_was_initialized_is_unread() {
    let kit = Kit::new(&[]).await;
    let lease = kit.owner.lease().expect("lease");
    let runtime = &lease.runtime;
    let sender = runtime
        .create_identity(account_setup(kit.relay.url()))
        .await
        .expect("create another account")
        .account
        .account_id_hex;
    let me = kit.scope.account().account_id_hex.clone();
    let group = runtime
        .create_group(&sender, "Both", std::slice::from_ref(&me), None)
        .await
        .expect("create a group")
        .operation
        .expect("the invitation");
    let id = hex::encode(group.as_slice());
    let row = || {
        let rows = runtime.chat_list(&me, true).expect("read the list");
        rows.into_iter().find(|row| row.group_id_hex == id)
    };
    let arrived = |text: &str| {
        row()
            .and_then(|row| row.last_message)
            .is_some_and(|message| message.plaintext == text)
    };

    eventually("the invitation arrives", || row().is_some()).await;
    tokio::time::timeout(Duration::from_secs(60), async {
        while let Err(error) = runtime.accept_group_invite(&me, &group).await {
            // A sync holds the client, and refused before it changed anything.
            assert!(matches!(error, AppError::AccountWorkerBusy), "{error}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("accepted in time");

    // Messages have their time in seconds, and the same second says nothing about which came first.
    let send = async |text: &str| {
        tokio::time::sleep(Duration::from_millis(1_100)).await;
        runtime
            .send_message(&sender, &group, text.as_bytes().to_vec())
            .await
            .expect("send");
        eventually(text, || arrived(text)).await;
    };
    // MDK counts nothing until a chat has a read position.
    for text in ["before", "also before"] {
        send(text).await;
        let row = row().expect("the row");
        assert_eq!((row.unread_count, row.last_read_message_id_hex), (0, None));
    }
    let read = kit.initialize(&id).await.expect("initialise");
    assert_eq!(read.expect("the row").unread_count, 0);
    for (count, text) in [(1, "after"), (2, "and again")] {
        send(text).await;
        assert_eq!(row().expect("the row").unread_count, count, "{text}");
    }
    // Opening it again does not count them as read.
    let again = kit.initialize(&id).await.expect("initialise");
    assert_eq!(again.expect("the row").unread_count, 2);
    drop(lease);
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn pins_lead_the_list_in_the_users_order() {
    let kit = Kit::new(&["One", "Two", "Three"]).await;
    let (opened, mut messages) = kit.open(view("chats"), None).await.expect("open");
    let ids = opened.snapshot.order.clone();
    let (last, middle) = (ids[2].clone(), ids[1].clone());

    let pins = kit.pin(&last.to_uppercase(), true).await.expect("pin");
    assert_eq!(pins.ordered_group_ids, [last.as_str()]);
    let update = kit
        .until(&mut messages, |data| data["order"][0] == last.as_str())
        .await;
    let row = &upsert(&update, &last).expect("the row")["row"];
    assert_eq!(
        (&row["pinned"], &row["pinnedPosition"]),
        (&json!(true), &json!(0))
    );

    let pins = kit.pin(&middle, true).await.expect("pin");
    assert_eq!(pins.ordered_group_ids, [middle.clone(), last.clone()]);
    let reorder = |order: Vec<String>| set_pinned_chat_order(kit.core(), kit.scope(), order);
    let pins = reorder(vec![last.clone(), middle.clone()])
        .await
        .expect("reorder");
    assert_eq!(pins.ordered_group_ids, [last.clone(), middle.clone()]);
    kit.until(&mut messages, |data| {
        data["order"][0] == last.as_str() && data["order"][1] == middle.as_str()
    })
    .await;
    for wrong in [
        vec![last.clone()],
        vec![last.clone(), last.clone()],
        vec![last.clone(), middle.clone(), ids[0].clone()],
    ] {
        assert_eq!(code(reorder(wrong).await), "InvalidChatPin");
    }
    assert_eq!(code(reorder(vec!["zz".into()]).await), "InvalidHex");

    kit.archive(&last, true).await.expect("archive");
    kit.until(&mut messages, |data| data["order"][0] == middle.as_str())
        .await;
    assert_eq!(code(kit.pin(&last, true).await), "InvalidChatPin");
    assert_eq!(code(kit.pin("abcd", true).await), "UnknownGroup");
    let pins = kit.pin(&middle, false).await.expect("unpin");
    assert!(
        pins.ordered_group_ids.is_empty(),
        "archiving unpinned the other"
    );
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn mutes_are_indefinite_or_end_by_themselves() {
    let kit = Kit::new(&["One"]).await;
    let (opened, mut messages) = kit.open(view("chats"), None).await.expect("open");
    let id = opened.snapshot.order[0].clone();
    let muted_query = json!({
        "view": "chats",
        "filter": [{ "type": "condition", "condition": "muted" }],
    });
    let mute = |until: Option<i64>| mute_chat_until(kit.core(), kit.scope(), id.clone(), until);
    let settings = || chat_notification_settings(kit.core(), kit.scope(), id.clone());

    assert!(!settings().await.expect("settings").muted);
    let muted = set_chat_muted(
        kit.core(),
        kit.scope(),
        id.clone(),
        MuteDuration::Indefinitely,
    )
    .await
    .expect("mute");
    assert!(muted.muted && muted.muted_until_ms.is_none());
    assert_eq!(muted.group_id_hex, id);
    let update = kit
        .until(&mut messages, |data| {
            upsert(data, &id).is_some_and(|row| row["row"]["muted"] == true)
        })
        .await;
    let row = upsert(&update, &id).expect("the row");
    assert_eq!(row["row"]["mutedUntilMs"], Value::Null);
    assert_eq!(row["actions"]["canUnmute"], true);
    assert_eq!(
        kit.ids(muted_query.clone()).await.expect("ids"),
        [id.as_str()]
    );

    let cleared = clear_chat_muted(kit.core(), kit.scope(), id.clone())
        .await
        .expect("unmute");
    assert!(!cleared.muted && cleared.muted_until_ms.is_none());

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("a time")
        .as_millis() as i64;
    let until = now + 3_000;
    let muted = mute(Some(until)).await.expect("mute");
    assert_eq!(muted.muted_until_ms, Some(EpochMs(until)));
    kit.until(&mut messages, |data| {
        upsert(data, &id).is_some_and(|row| row["row"]["mutedUntilMs"] == until)
    })
    .await;
    // Nothing else happens: the window itself notices that the time came.
    kit.until(&mut messages, |data| {
        upsert(data, &id).is_some_and(|row| row["row"]["muted"] == false)
    })
    .await;
    assert!(kit.ids(muted_query).await.expect("ids").is_empty());
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_mute_for_a_while_ends_by_the_cores_clock() {
    let kit = Kit::new(&["One"]).await;
    let id = kit.ids(view("chats")).await.expect("ids")[0].clone();
    let now = || {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("a time")
            .as_millis() as i64
    };
    let before = now();
    let muted = set_chat_muted(
        kit.core(),
        kit.scope(),
        id.clone(),
        MuteDuration::EightHours,
    )
    .await
    .expect("mute");
    let until = muted.muted_until_ms.expect("an end").0;
    assert!((before + 28_800_000..=now() + 28_800_000).contains(&until));
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn read_from_a_row_clears_the_users_mark_of_a_chat_without_messages() {
    let kit = Kit::new(&["One"]).await;
    let id = kit.ids(view("chats")).await.expect("ids")[0].clone();
    let read = || mark_chat_read(kit.core(), kit.scope(), id.clone());
    assert!(read().await.expect("nothing to read").is_none());
    kit.mark_unread(&id, true).await.expect("mark");
    let row = read().await.expect("read").expect("the row");
    assert!(!row.manually_marked_unread);
    let gone = mark_chat_read(kit.core(), kit.scope(), "abcd".to_owned()).await;
    assert!(gone.expect("no such chat").is_none());
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_row_says_what_its_swipes_and_menu_offer() {
    let kit = Kit::new(&["One"]).await;
    let (opened, _messages) = kit.open(view("chats"), None).await.expect("open");
    let row = &opened.snapshot.upserts[0];
    assert_eq!(row.offer, RowOffer::of(&row.actions, &row.row, false));
    assert!(row.offer.menu.contains(&ChatAction::Pin), "{:?}", row.offer);
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn queries_select_the_same_chats_in_a_window_and_outside_it() {
    let kit = Kit::new(&["One", "Two", "Three"]).await;
    let all = kit.ids(view("chats")).await.expect("ids");
    assert_eq!(all.len(), 3);
    kit.mark_unread(&all[0], true).await.expect("mark");
    let query = json!({
        "view": "chats",
        "filter": [
            { "type": "any", "children": [1, 2] },
            { "type": "condition", "condition": "manualUnread" },
            { "type": "groupIds", "groupIds": [all[2].to_uppercase()] },
        ],
    });
    let expected = [all[0].clone(), all[2].clone()];
    let (opened, mut messages) = kit.open(query.clone(), None).await.expect("open");
    assert_eq!(opened.snapshot.order, expected);
    assert_eq!(kit.ids(query.clone()).await.expect("ids"), expected);
    // The window shows one row only, and the ids are those of the whole list.
    let (small, _small) = kit.open(view("chats"), Some(1)).await.expect("open");
    assert_eq!(small.snapshot.order.len(), 1);

    let revalidate = |query: Value, ids: Vec<String>| {
        revalidate_chat_list_ids(kit.core(), kit.scope(), parse(query), ids)
    };
    let selected = vec![
        all[2].to_uppercase(),
        all[1].clone(),
        all[0].clone(),
        all[2].clone(),
    ];
    assert_eq!(
        revalidate(query, selected).await.expect("revalidate"),
        [all[2].clone(), all[0].clone()],
        "in the caller's order, once each, and only those that match"
    );
    let bad = revalidate(view("chats"), vec!["not hex".into()]).await;
    assert_eq!(code(bad), "InvalidHex");

    // A chat leaves the window when it stops matching.
    kit.mark_unread(&all[0], false).await.expect("mark");
    kit.until(&mut messages, |data| data["removed"] == json!([all[0]]))
        .await;

    let search =
        |text: &str| json!({ "view": "chats", "filter": [{ "type": "text", "text": text }] });
    let found = kit.ids(search(" tWO ")).await.expect("ids");
    assert_eq!(found.len(), 1);
    let (window, _messages) = kit.open(search(" tWO "), None).await.expect("open");
    assert_eq!(window.snapshot.order, found);

    let messages_query =
        json!({ "view": "chats", "filter": [{ "type": "messageText", "text": "friday" }] });
    assert!(
        kit.ids(messages_query.clone())
            .await
            .expect("ids")
            .is_empty()
    );
    let group = group_id_from_hex(&found[0]).expect("a group id");
    let lease = kit.owner.lease().expect("lease");
    lease
        .runtime
        .send_message(
            &kit.scope.account().account_ref,
            &group,
            b"Pizza on FRIDAY".to_vec(),
        )
        .await
        .expect("send");
    drop(lease);
    assert_eq!(kit.ids(messages_query.clone()).await.expect("ids"), found);
    let refused = kit.open(messages_query, None).await.err().expect("refused");
    assert_eq!(
        serde_json::to_value(refused).expect("serialise"),
        json!({ "code": "InvalidChatListQuery", "reason": "messageTextInWindow" })
    );
    let shared = json!({
        "view": "chats",
        "filter": [
            { "type": "all", "children": [1, 1] },
            { "type": "condition", "condition": "pinned" },
        ],
    });
    assert_eq!(code(kit.ids(shared.clone()).await), "InvalidChatListQuery");
    assert_eq!(code(kit.open(shared, None).await), "InvalidChatListQuery");
    let long = search(&"x".repeat(1025));
    assert_eq!(code(kit.ids(long).await), "InvalidChatListQuery");

    let row = |id: &str| presented_chat_list_row(kit.core(), kit.scope(), id.to_owned());
    let known = row(&all[1].to_uppercase()).await.expect("read");
    assert_eq!(known.expect("the row").row.group_id_hex, all[1]);
    assert!(row("abcd").await.expect("read").is_none());
    assert_eq!(code(row("zz").await), "InvalidHex");
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn nothing_reaches_an_account_that_is_no_longer_active() {
    let kit = Kit::new(&["One"]).await;
    let id = kit.ids(view("chats")).await.expect("ids")[0].clone();
    let (opened, _messages) = kit.open(view("chats"), None).await.expect("open");
    kit.core.session().deactivate().await;

    assert_eq!(code(kit.open(view("chats"), None).await), "scopeClosed");
    assert_eq!(code(kit.ids(view("chats")).await), "scopeClosed");
    assert_eq!(code(kit.pin(&id, true).await), "scopeClosed");
    assert_eq!(code(kit.archive(&id, true).await), "scopeClosed");
    assert_eq!(code(kit.mark_unread(&id, true).await), "scopeClosed");
    let window =
        return_chat_list_window_to_top(kit.core(), opened.sub_id, opened.snapshot.sequence).await;
    assert_eq!(code(window), "ChatWindowClosed");
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn what_the_user_asks_for_brings_a_suspended_runtime_back() {
    let kit = Kit::new(&["One"]).await;
    let id = kit.ids(view("chats")).await.expect("ids")[0].clone();
    kit.owner.suspend().await;
    assert_eq!(code(kit.ids(view("chats")).await), "runtimeUnavailable");
    let settings = chat_notification_settings(kit.core(), kit.scope(), id.clone()).await;
    assert_eq!(code(settings), "runtimeUnavailable");
    assert_eq!(kit.owner.state().phase, RuntimePhase::Suspended);
    let pins = kit.pin(&id, true).await.expect("pin");
    assert_eq!(pins.ordered_group_ids, [id]);
    kit.owner.shut_down().await;
}

#[tokio::test]
async fn opening_stops_when_the_account_is_switched_away() {
    let owner = RuntimeOwner::new(MarmotHost::new(
        None,
        testing::config(Vec::new(), MemorySecretStore::default()),
    ));
    let session = SessionState::new(SubscriptionRegistry::new(owner.subscribe()));
    let account = ScopeAccount {
        account_ref: "alice".into(),
        account_id_hex: "aa".into(),
    };
    let scope = session
        .activate(session.request(), account)
        .await
        .expect("activate");
    assert_eq!(until_scope_closes(&scope, async { 7 }).await, Ok(7));
    let (answer, ()) = tokio::join!(
        until_scope_closes(&scope, std::future::pending::<()>()),
        session.deactivate()
    );
    assert_eq!(answer, Err(OpenError::SCOPE_CLOSED));
    let late = until_scope_closes(&scope, async {}).await;
    assert_eq!(late, Err(OpenError::SCOPE_CLOSED));
}

/// A received radio message MDK doesn't have is the chat's preview, marked as by radio, and one more unread; the live list
/// is sent again when the radio changes, and once the user read it the count is MDK's again (#1030).
#[tokio::test(flavor = "multi_thread")]
async fn a_radio_message_is_the_chats_preview_and_counts_unread() {
    let kit = Kit::new(&["Radio"]).await;
    let id = kit.ids(view("chats")).await.expect("ids").remove(0);
    let (opened, mut messages) = kit.open(view("chats"), None).await.expect("open");
    let first = serde_json::to_value(&opened.snapshot).expect("serialise");
    let before = upsert(&first, &id).expect("the row")["row"].clone();
    assert!(before["lastMessage"].is_null() || before["lastMessage"]["radio"].is_null());

    let lease = kit.owner.lease().expect("lease");
    let path = crate::radio::scope::path(&kit.scope, &lease, &Default::default())
        .await
        .expect("the radio path");
    let overlay = crate::radio::scope::overlay(&kit.scope, &lease);
    drop(lease);
    let message_id = "ab".repeat(32);
    let sent_at = (crate::radio::scope::now_seconds() + 5) * 1000;
    let mut message = crate::radio::RadioMessage::sent(
        &id,
        &message_id,
        &"cd".repeat(32),
        sent_at,
        (1, 0),
        String::new(),
        0,
        sent_at,
    );
    message.outgoing = false;
    message.ack = None;
    message.confirm_by = None;
    message.text = Some("By radio".to_owned());
    assert!(path.store().add_message(message).expect("kept"));
    kit.scope.radio().tell(crate::radio::RadioUpdate::Message {
        chat_id: id.clone(),
        message_id: message_id.clone(),
    });
    let shown = kit
        .until(&mut messages, |update| {
            upsert(update, &id)
                .is_some_and(|row| row["row"]["lastMessage"]["messageIdHex"] == message_id)
        })
        .await;
    let row = &upsert(&shown, &id).expect("the row")["row"];
    assert_eq!(row["lastMessage"]["plaintext"], "By radio");
    assert_eq!(row["lastMessage"]["kind"], 9);
    assert_eq!(row["lastMessage"]["radio"]["outgoing"], false);
    assert_eq!(
        row["unreadCount"],
        before["unreadCount"].as_u64().unwrap() + 1
    );
    assert_eq!(row["hasUnread"], true);
    let presented = presented_chat_list_row(kit.core(), kit.scope(), id.clone())
        .await
        .expect("a row")
        .expect("the chat");
    assert_eq!(presented.row.unread_count, row["unreadCount"]);
    assert!(
        presented
            .row
            .last_message
            .is_some_and(|last| last.radio.is_some())
    );

    // Read as a row of its own.
    assert!(overlay.mark_read(&id, &message_id));
    let read = kit
        .until(&mut messages, |update| {
            upsert(update, &id)
                .is_some_and(|row| row["row"]["unreadCount"] == before["unreadCount"])
        })
        .await;
    let row = &upsert(&read, &id).expect("the row")["row"];
    assert_eq!(
        row["lastMessage"]["messageIdHex"], message_id,
        "still the preview"
    );
    kit.owner.shut_down().await;
}
