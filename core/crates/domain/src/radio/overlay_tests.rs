// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/tests/radio_chat.rs (a message that comes both ways
// shows once, and keeps its radio mark). Brian allowed taking the radio code from main (2026-12-03). White Noise has no
// radio.

use super::*;
use crate::radio::view::RadioConfirmation;

/// A received radio message of the chat `chat`, sent at `second`.
fn received(id: &str, second: u64, text: Option<&str>) -> RadioMessage {
    RadioMessage {
        chat_id: "chat".to_owned(),
        id: id.to_owned(),
        outgoing: false,
        sender: "bb".repeat(32),
        text: text.map(str::to_owned),
        sent_at: second * 1000,
        key_number: Some(1),
        counter: Some(0),
        kept_at: second * 1000 + 300,
        deleted: false,
        expires_at: None,
        expired: false,
        ack: None,
        retry_acks: Vec::new(),
        confirmed: false,
        confirm_by: None,
        timed_out: false,
        read: false,
        hops: None,
        snr_quarter_db: None,
        confirmed_at: None,
    }
}

fn sent(id: &str, second: u64) -> RadioMessage {
    RadioMessage::sent(
        "chat",
        id,
        &"aa".repeat(32),
        second * 1000,
        (1, 0),
        "0001".to_owned(),
        second * 1000 + 6000,
        second * 1000 + 100,
    )
}

fn row(id: &str, second: u64) -> RadioRow {
    ChatOverlay::from_messages(&[received(id, second, Some("text"))])
        .rows
        .remove(0)
}

#[test]
fn only_a_received_text_mdk_lacks_is_a_row_and_every_message_keeps_its_mark() {
    let gone = RadioMessage {
        deleted: true,
        ..received("deleted", 12, None)
    };
    let expired = RadioMessage {
        expired: true,
        ..received("expired", 13, None)
    };
    let overlay = ChatOverlay::from_messages(&[
        received("later", 20, Some("Second")),
        received("first", 10, Some("First")),
        // Its relay copy came: MDK's row shows it.
        received("copied", 11, None),
        gone,
        expired,
        sent("mine", 15),
    ]);
    let ids: Vec<&str> = overlay.rows.iter().map(|row| row.id.as_str()).collect();
    assert_eq!(ids, ["first", "later"], "oldest first");
    assert_eq!(overlay.rows[0].text, "First");
    assert_eq!(overlay.rows[0].timeline_at(), 10);
    assert_eq!(overlay.marks.len(), 6, "each keeps its radio mark");
    let copied = overlay.mark("copied").unwrap();
    assert!(!copied.outgoing && copied.confirmation.is_none());
    assert_eq!(
        overlay.mark("mine").unwrap().confirmation,
        Some(RadioConfirmation::Awaiting)
    );
    assert!(overlay.mark("unknown").is_none());
}

#[test]
fn a_row_is_unread_until_seen_or_passed_by_mdks_read_state() {
    let overlay = ChatOverlay::from_messages(&[
        received("a", 10, Some("a")),
        RadioMessage {
            read: true,
            ..received("b", 20, Some("b"))
        },
        received("c", 30, Some("c")),
    ]);
    let unread = |read: Option<u64>| -> Vec<String> {
        overlay.unread(read).map(|row| row.id.clone()).collect()
    };
    assert_eq!(unread(None), ["a", "c"]);
    assert_eq!(unread(Some(10)), ["c"], "the same second counts as read");
    assert!(unread(Some(30)).is_empty());
}

#[test]
fn radio_rows_go_between_mdks_by_time_and_only_within_the_page() {
    let rows = [
        row("r5", 5),
        row("r20", 20),
        row("r20b", 20),
        row("r40", 40),
    ];
    use Slot::{Native as N, Radio as R};
    // The whole conversation: every row, a radio row after MDK's of the same second.
    assert_eq!(
        place(&[10, 20, 30], false, false, &rows),
        [R(0), N(0), N(1), R(1), R(2), N(2), R(3)]
    );
    // Older messages are on another page: the oldest radio row too.
    assert_eq!(
        place(&[10, 20, 30], true, false, &rows),
        [N(0), N(1), R(1), R(2), N(2), R(3)]
    );
    // Newer ones are: the newest radio row too.
    assert_eq!(
        place(&[10, 20, 30], false, true, &rows),
        [R(0), N(0), N(1), R(1), R(2), N(2)]
    );
    // MDK has nothing: the radio rows alone.
    assert_eq!(place(&[], false, false, &rows), [R(0), R(1), R(2), R(3)]);
    assert_eq!(place(&[], true, true, &rows), [R(0), R(1), R(2), R(3)]);
}

#[test]
fn a_radio_rows_neighbors_are_mdks_rows_on_either_side() {
    let rows = [row("r5", 5), row("r25", 25), row("r40", 40)];
    let slots = place(&[10, 20, 30], false, false, &rows);
    let found = neighbors(&slots, &["m10", "m20", "m30"], &rows);
    let around = |before: Option<&str>, after: Option<&str>| Neighbors {
        before: before.map(str::to_owned),
        after: after.map(str::to_owned),
    };
    assert_eq!(found["r5"], around(None, Some("m10")));
    assert_eq!(found["r25"], around(Some("m20"), Some("m30")));
    assert_eq!(found["r40"], around(Some("m30"), None));
    let alone = neighbors(&place(&[], false, false, &rows), &[], &rows);
    assert_eq!(alone["r25"], around(None, None));
}

#[test]
fn a_chat_list_row_shows_a_newer_radio_row_and_counts_it_unread() {
    let overlay = ChatOverlay::from_messages(&[
        received("old", 10, Some("Old")),
        received("new", 30, Some("Meet at the old mill")),
        sent("mine", 20),
    ]);
    // MDK's last message is older: the radio row is the preview.
    let shown = RowRadio::new(&overlay, Some(("mine", 20)), Some(10));
    let last = shown.last.as_ref().unwrap();
    assert_eq!(last.text, "Meet at the old mill");
    assert!(!shown.mark.as_ref().unwrap().outgoing);
    assert_eq!(
        (shown.unread, shown.first_unread.as_deref()),
        (1, Some("new"))
    );

    // MDK's last message is newer: it stays the preview, with its own mark.
    let mdk = RowRadio::new(&overlay, Some(("mine", 40)), None);
    assert!(mdk.last.is_none());
    assert_eq!(
        mdk.mark.unwrap().confirmation,
        Some(RadioConfirmation::Awaiting)
    );
    assert_eq!((mdk.unread, mdk.first_unread.as_deref()), (2, Some("old")));

    // No last message in MDK at all.
    let alone = RowRadio::new(&overlay, None, None);
    assert_eq!(alone.last.unwrap().id, "new");

    // The relay copy came: MDK's row is the preview, and keeps the radio mark.
    let copied =
        ChatOverlay::from_messages(&[received("new", 30, None), received("old", 10, None)]);
    let after = RowRadio::new(&copied, Some(("new", 30)), Some(30));
    assert!(after.last.is_none() && after.unread == 0);
    assert!(!after.mark.unwrap().outgoing);
    assert!(RowRadio::new(&ChatOverlay::default(), Some(("x", 1)), None).is_empty());
}

#[test]
fn reading_a_radio_row_reads_those_before_it() {
    let folder = tempfile::tempdir().unwrap();
    let shared = Arc::new(RadioShared::default());
    let store = shared
        .store_or_open(|| Ok::<_, ()>(RadioStore::open(folder.path(), &account(), &secret())))
        .unwrap();
    for message in [
        received("a", 10, Some("a")),
        received("b", 20, Some("b")),
        received("c", 30, Some("c")),
        sent("mine", 25),
    ] {
        store.add_message(message).unwrap();
    }
    let overlay = RadioOverlay::new(shared, Arc::new(|_, _| false));
    let mut updates = overlay.updates();
    assert!(!overlay.mark_read("chat", "mine"), "a sent one isn't a row");
    assert!(!overlay.mark_read("other", "b"), "nor one of another chat");
    assert!(overlay.mark_read("chat", "b"));
    assert_eq!(
        updates.try_recv().unwrap(),
        RadioUpdate::Message {
            chat_id: "chat".to_owned(),
            message_id: "b".to_owned()
        }
    );
    let unread: Vec<String> = overlay
        .chat("chat")
        .unread(None)
        .map(|row| row.id.clone())
        .collect();
    assert_eq!(unread, ["c"]);
}

#[test]
fn a_row_whose_relay_copy_came_loses_its_text_and_keeps_its_mark() {
    let folder = tempfile::tempdir().unwrap();
    let shared = Arc::new(RadioShared::default());
    let store = shared
        .store_or_open(|| Ok::<_, ()>(RadioStore::open(folder.path(), &account(), &secret())))
        .unwrap();
    store
        .add_message(received("copied", 10, Some("Hello")))
        .unwrap();
    store
        .add_message(received("waiting", 20, Some("Still here")))
        .unwrap();
    let overlay = RadioOverlay::new(Arc::clone(&shared), Arc::new(|_, id| id == "copied"));
    let chat = overlay.chat("chat");
    assert_eq!(chat.rows.len(), 1);
    assert_eq!(chat.rows[0].id, "waiting");
    assert!(chat.mark("copied").is_some(), "the mark stays");
    assert!(
        store.message("copied").unwrap().text.is_none(),
        "the store drops the text"
    );
    assert_eq!(overlay.chats()["chat"], chat);
    // Without a store, nothing lies over MDK's rows.
    let none = RadioOverlay::new(Arc::new(RadioShared::default()), Arc::new(|_, _| false));
    assert!(none.chat("chat").rows.is_empty() && none.chats().is_empty());
}

#[test]
fn commands_about_a_radio_row_name_mdks_row_next_to_it() {
    let overlay = RadioOverlay::new(Arc::new(RadioShared::default()), Arc::new(|_, _| false));
    let around = |before: Option<&str>, after: Option<&str>| Neighbors {
        before: before.map(str::to_owned),
        after: after.map(str::to_owned),
    };
    overlay.shown(
        "chat",
        HashMap::from([
            ("r1".to_owned(), around(Some("m1"), Some("m2"))),
            ("r2".to_owned(), around(None, Some("m1"))),
        ]),
    );
    assert_eq!(overlay.native_id("r1".to_owned()), "m1");
    assert_eq!(overlay.native_id("r2".to_owned()), "m1");
    assert_eq!(overlay.native_id("m9".to_owned()), "m9");
    // A later window of the chat without r2.
    overlay.shown(
        "chat",
        HashMap::from([("r1".to_owned(), around(Some("m1"), None))]),
    );
    assert!(overlay.neighbors("r2").is_none());
    assert_eq!(overlay.native_id("r2".to_owned()), "r2");
}

fn account() -> marmot_account::AccountSummary {
    marmot_account::AccountSummary {
        label: "aa".repeat(32),
        account_id_hex: "aa".repeat(32),
        local_signing: true,
        external_signing: false,
        signed_out: false,
        unlinked: false,
    }
}

fn secret() -> super::super::AccountSecret {
    zeroize::Zeroizing::new([7; 32])
}
