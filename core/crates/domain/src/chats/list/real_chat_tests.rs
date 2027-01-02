// SPDX-License-Identifier: AGPL-3.0-only

use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicUsize, Ordering},
};

use tokio::sync::mpsc;

use super::*;
use crate::{chats::list::presented_row, subscriptions::Revision};

fn message() -> app::ChatListMessagePreview {
    app::ChatListMessagePreview {
        group_system: None,
        message_id_hex: "m1".to_owned(),
        sender: "PRIVATE sender".to_owned(),
        sender_display_name: None,
        plaintext: "PRIVATE text".to_owned(),
        kind: 9,
        tags: Vec::new(),
        timeline_at: 1,
        retention_seconds: None,
        retention_expires_at: None,
        deleted: false,
        deletion_source: Default::default(),
        attachment_kind: None,
        attachment_count: 0,
        delivery_state: Default::default(),
        media_json: None,
    }
}

fn chat(id: &str, name: &str, with_message: bool) -> app::PresentedChatRow {
    let mut row = presented_row(id);
    row.row.group_name = name.to_owned();
    row.row.last_message = with_message.then(message);
    row
}

fn window(sequence: u64, rows: Vec<app::PresentedChatRow>) -> Snapshot {
    Snapshot {
        subscription_generation: "looked".into(),
        sequence,
        view: app::ChatListView::Chats,
        rows,
        has_more_before: false,
        has_more_after: false,
        anchor: app::ChatListAnchorOutcome::Top,
    }
}

#[test]
fn only_the_rows_with_a_message_are_asked_about() {
    let snapshot = window(
        1,
        vec![
            chat("c1", "Note to self", true),
            chat("c2", "Invited", false),
            chat("c3", "Friends", true),
        ],
    );
    assert_eq!(
        with_messages(&snapshot),
        [
            ("c1".to_owned(), "Note to self".to_owned()),
            ("c3".to_owned(), "Friends".to_owned())
        ]
    );
}

#[test]
fn the_active_and_the_archived_chats_are_looked_in() {
    assert_eq!(VIEWS, [ChatListView::Chats, ChatListView::Archived]);
    for view in VIEWS {
        let query = ChatListViewQuery {
            view,
            filter: Vec::new(),
        };
        assert!(
            app::ChatListViewQuery::try_from(query).is_ok(),
            "MDK takes it"
        );
    }
}

struct Replacements(mpsc::UnboundedReceiver<Snapshot>);

impl SubscriptionSource for Replacements {
    type Item = Snapshot;
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<Snapshot> {
        self.0
            .recv()
            .await
            .map_or(Received::Ended(None), Received::Item)
    }

    fn revision(item: &Snapshot) -> Option<Revision> {
        Some(Revision {
            generation: item.subscription_generation.clone(),
            sequence: item.sequence,
        })
    }
}

/// The watch, with the windows it opened, by view, and whether it found a real chat.
struct Running {
    windows: mpsc::UnboundedReceiver<(ChatListView, mpsc::UnboundedSender<Snapshot>)>,
    opened: Arc<AtomicUsize>,
    found: Arc<AtomicBool>,
}

impl Running {
    /// `first` is what each window shows at first; a row is real when its name is not "Note to self".
    fn start(first: Vec<app::PresentedChatRow>, opens: bool) -> Self {
        let (give, windows) = mpsc::unbounded_channel();
        let opened = Arc::new(AtomicUsize::new(0));
        let found = Arc::new(AtomicBool::new(false));
        let open = {
            let opened = opened.clone();
            move |view: ChatListView| {
                opened.fetch_add(1, Ordering::SeqCst);
                let (sender, receiver) = mpsc::unbounded_channel();
                give.send((view, sender)).expect("the test follows");
                let first = window(1, first.clone());
                async move { opens.then(|| (Replacements(receiver), first)) }
            }
        };
        let asked = Arc::new(Mutex::new(Vec::new()));
        let real = move |snapshot: Snapshot| {
            let rows = with_messages(&snapshot);
            asked.lock().expect("asked").extend(rows.clone());
            async move { rows.iter().any(|(_, name)| name != "Note to self") }
        };
        let done = found.clone();
        tokio::spawn(async move {
            until_real(open, real, Duration::from_secs(5)).await;
            done.store(true, Ordering::SeqCst);
        });
        Self {
            windows,
            opened,
            found,
        }
    }

    async fn window(&mut self) -> (ChatListView, mpsc::UnboundedSender<Snapshot>) {
        self.windows.recv().await.expect("a window")
    }
}

async fn settle() {
    for _ in 0..20 {
        tokio::task::yield_now().await;
    }
}

#[tokio::test(start_paused = true)]
async fn a_real_chat_among_the_first_rows_is_found_at_once() {
    let running = Running::start(vec![chat("c1", "Friends", true)], true);
    settle().await;
    assert!(running.found.load(Ordering::SeqCst));
}

#[tokio::test(start_paused = true)]
async fn the_note_to_self_and_empty_chats_are_not_real_until_a_message_comes_in_either_view() {
    let mut running = Running::start(
        vec![
            chat("n", "Note to self", true),
            chat("c1", "Invited", false),
        ],
        true,
    );
    let (first_view, _chats) = running.window().await;
    let (second_view, archived) = running.window().await;
    assert_eq!([first_view, second_view], VIEWS);
    settle().await;
    assert!(!running.found.load(Ordering::SeqCst));

    archived
        .send(window(2, vec![chat("c2", "Old friends", true)]))
        .expect("sent");
    settle().await;
    assert!(
        running.found.load(Ordering::SeqCst),
        "an archived chat counts"
    );
}

#[tokio::test(start_paused = true)]
async fn windows_that_mdk_closed_or_could_not_open_are_opened_again_after_a_while() {
    let mut running = Running::start(Vec::new(), true);
    let (_, chats) = running.window().await;
    let _archived = running.window().await;
    drop(chats);
    settle().await;
    assert_eq!(running.opened.load(Ordering::SeqCst), 2);
    tokio::time::sleep(Duration::from_secs(5)).await;
    settle().await;
    assert_eq!(running.opened.load(Ordering::SeqCst), 4);

    let refused = Running::start(Vec::new(), false);
    settle().await;
    assert_eq!(refused.opened.load(Ordering::SeqCst), 2);
    tokio::time::sleep(Duration::from_secs(5)).await;
    settle().await;
    assert_eq!(refused.opened.load(Ordering::SeqCst), 4);
    assert!(!refused.found.load(Ordering::SeqCst));
}
