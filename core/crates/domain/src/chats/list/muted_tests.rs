// SPDX-License-Identifier: AGPL-3.0-only

use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicUsize, Ordering},
};

use tokio::sync::mpsc;

use super::*;
use crate::{chats::list::presented_row, subscriptions::Revision};

fn muted(id: &str) -> app::PresentedChatRow {
    let mut row = presented_row(id);
    row.actions.can_archive = true;
    row
}

fn window(sequence: u64, rows: Vec<app::PresentedChatRow>) -> Snapshot {
    Snapshot {
        subscription_generation: "muted".into(),
        sequence,
        view: app::ChatListView::Chats,
        rows,
        has_more_before: false,
        has_more_after: false,
        anchor: app::ChatListAnchorOutcome::Top,
    }
}

#[test]
fn a_muted_chat_is_archived_once_while_it_stays_muted_and_again_when_it_comes_back() {
    let mut archiving = Archiving::default();
    let mut cannot = muted("c3");
    cannot.actions.can_archive = false;
    let mut already = muted("c4");
    already.row.archived = true;
    assert_eq!(
        archiving.due(&[muted("c1"), muted("c2"), cannot, already]),
        ["c1", "c2"]
    );
    assert!(
        archiving.due(&[muted("c1"), muted("c2")]).is_empty(),
        "asked once"
    );
    assert!(archiving.due(&[muted("c2")]).is_empty());
    assert_eq!(
        archiving.due(&[muted("c1"), muted("c2")]),
        ["c1"],
        "back among the muted chats"
    );
}

#[test]
fn the_window_is_of_the_muted_chats_among_the_active_ones() {
    let query = serde_json::to_value(muted_chats()).expect("a query");
    let filter = serde_json::json!([{ "type": "condition", "condition": "muted" }]);
    assert_eq!(
        query,
        serde_json::json!({ "view": "chats", "filter": filter })
    );
    assert!(
        app::ChatListViewQuery::try_from(muted_chats()).is_ok(),
        "MDK takes it"
    );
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

/// The task, with the setting, the windows it opened and what it archived.
struct Running {
    on: Arc<AtomicBool>,
    changes: watch::Sender<()>,
    windows: mpsc::UnboundedReceiver<mpsc::UnboundedSender<Snapshot>>,
    opened: Arc<AtomicUsize>,
    archived: Arc<Mutex<Vec<String>>>,
    task: tokio::task::JoinHandle<()>,
}

impl Running {
    fn start(on: bool, first: Vec<app::PresentedChatRow>) -> Self {
        let on = Arc::new(AtomicBool::new(on));
        let (changes, followed) = watch::channel(());
        let (give, windows) = mpsc::unbounded_channel();
        let opened = Arc::new(AtomicUsize::new(0));
        let archived = Arc::new(Mutex::new(Vec::new()));
        let open = {
            let opened = opened.clone();
            move || {
                opened.fetch_add(1, Ordering::SeqCst);
                let (sender, receiver) = mpsc::unbounded_channel();
                give.send(sender).expect("the test follows");
                let first = window(1, first.clone());
                async move { Some((Replacements(receiver), first)) }
            }
        };
        let archive = {
            let archived = archived.clone();
            move |id: String| {
                archived.lock().expect("archived").push(id);
                async {}
            }
        };
        let setting = on.clone();
        let task = tokio::spawn(keep_archived(
            move || setting.load(Ordering::SeqCst),
            followed,
            open,
            archive,
            Duration::from_secs(5),
        ));
        Self {
            on,
            changes,
            windows,
            opened,
            archived,
            task,
        }
    }

    fn turn(&self, on: bool) {
        self.on.store(on, Ordering::SeqCst);
        self.changes.send_replace(());
    }

    fn archived(&self) -> Vec<String> {
        std::mem::take(&mut *self.archived.lock().expect("archived"))
    }
}

async fn settle() {
    for _ in 0..20 {
        tokio::task::yield_now().await;
    }
}

#[tokio::test(start_paused = true)]
async fn nothing_is_opened_or_archived_while_the_setting_is_off() {
    let running = Running::start(false, vec![muted("c1")]);
    settle().await;
    assert_eq!(running.opened.load(Ordering::SeqCst), 0);
    running.turn(true);
    settle().await;
    assert_eq!(running.opened.load(Ordering::SeqCst), 1);
    assert_eq!(running.archived(), ["c1"]);
}

#[tokio::test(start_paused = true)]
async fn each_chat_that_is_muted_later_is_archived_until_the_setting_is_turned_off() {
    let mut running = Running::start(true, vec![]);
    let window_one = running.windows.recv().await.expect("a window");
    window_one.send(window(2, vec![muted("c2")])).expect("sent");
    settle().await;
    assert_eq!(running.archived(), ["c2"]);

    running.turn(false);
    settle().await;
    assert!(
        window_one.is_closed(),
        "the window is closed while it is off"
    );
    running.turn(true);
    let window_two = running.windows.recv().await.expect("opened again");
    window_two.send(window(2, vec![muted("c3")])).expect("sent");
    settle().await;
    assert_eq!(running.archived(), ["c3"]);
}

#[tokio::test(start_paused = true)]
async fn a_window_that_mdk_closed_is_opened_again_after_a_while() {
    let mut running = Running::start(true, vec![]);
    drop(running.windows.recv().await.expect("a window"));
    settle().await;
    assert_eq!(running.opened.load(Ordering::SeqCst), 1);
    tokio::time::sleep(Duration::from_secs(5)).await;
    settle().await;
    assert_eq!(running.opened.load(Ordering::SeqCst), 2);
}

#[tokio::test(start_paused = true)]
async fn it_ends_when_nobody_can_tell_of_a_change() {
    let running = Running::start(false, vec![]);
    drop(running.changes);
    tokio::time::timeout(Duration::from_secs(1), running.task)
        .await
        .expect("ended")
        .expect("no panic");
}
