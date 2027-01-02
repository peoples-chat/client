// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-iosTests/ChatsListViewModelTests.swift, with the left groups among the chats.

use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
};

use serde_json::json;
use tokio::sync::mpsc;

use super::*;
use crate::chats::list::presented_row;

/// A row of `id` with its activity at `at`.
fn chat(id: &str, at: u64) -> app::PresentedChatRow {
    let mut row = presented_row(id);
    row.row.activity_sort_at = at;
    row
}

fn pinned(id: &str, place: u32) -> app::PresentedChatRow {
    let mut row = chat(id, 0);
    row.row.pinned = true;
    row.row.pinned_position = Some(place);
    row
}

fn archived(mut row: app::PresentedChatRow) -> app::PresentedChatRow {
    row.row.archived = true;
    row
}

fn window(sequence: u64, rows: Vec<app::PresentedChatRow>) -> Snapshot {
    Snapshot {
        subscription_generation: "chats".into(),
        sequence,
        view: app::ChatListView::Chats,
        rows,
        has_more_before: false,
        has_more_after: false,
        anchor: Anchor::Top,
    }
}

fn left(sequence: u64, rows: Vec<app::PresentedChatRow>) -> Snapshot {
    Snapshot {
        subscription_generation: "left".into(),
        view: app::ChatListView::Left,
        ..window(sequence, rows)
    }
}

fn more(before: bool, after: bool, snapshot: Snapshot) -> Snapshot {
    Snapshot {
        has_more_before: before,
        has_more_after: after,
        ..snapshot
    }
}

fn ids(snapshot: &Snapshot) -> Vec<&str> {
    snapshot
        .rows
        .iter()
        .map(|row| row.row.group_id_hex.as_str())
        .collect()
}

#[test]
fn rows_are_in_mdks_order_pinned_by_place_then_the_newest_then_the_id() {
    let mut rows = [
        chat("e1", 5),
        chat("e2", 9),
        pinned("e3", 1),
        pinned("e4", 0),
        chat("e0", 5),
    ];
    rows.sort_by(row_order);
    let order: Vec<_> = rows
        .iter()
        .map(|row| row.row.group_id_hex.as_str())
        .collect();
    assert_eq!(order, ["e4", "e3", "e2", "e0", "e1"]);
}

#[test]
fn the_left_groups_fall_among_the_chats_in_their_order() {
    let chats = window(1, vec![chat("a1", 10), chat("a2", 5), chat("a3", 1)]);
    let shown = merged(
        Some(&chats),
        &left(1, vec![chat("b1", 20), chat("b2", 3)]),
        false,
    );
    assert_eq!(ids(&shown), ["b1", "a1", "a2", "b2", "a3"]);
    assert_eq!(shown.view, app::ChatListView::Chats);
}

#[test]
fn a_left_group_outside_a_window_with_more_waits_until_the_window_reaches_it() {
    let chats = more(true, true, window(1, vec![chat("a1", 10), chat("a2", 5)]));
    let departed = left(1, vec![chat("b1", 20), chat("b2", 7), chat("b3", 1)]);
    assert_eq!(
        ids(&merged(Some(&chats), &departed, false)),
        ["a1", "b2", "a2"]
    );
    let nothing = more(false, true, window(1, vec![]));
    assert!(merged(Some(&nothing), &departed, false).rows.is_empty());
}

#[test]
fn there_is_more_after_while_either_window_has_more() {
    let chats = window(1, vec![chat("a1", 10)]);
    let shown = merged(
        Some(&chats),
        &more(false, true, left(1, vec![chat("b1", 20)])),
        false,
    );
    assert_eq!(ids(&shown), ["b1", "a1"]);
    assert!(shown.has_more_after);
    assert!(!merged(Some(&chats), &left(1, vec![]), false).has_more_after);
}

#[test]
fn the_archived_left_groups_are_among_the_archived_chats_and_the_others_among_the_chats() {
    let chats = window(1, vec![chat("a1", 10)]);
    let departed = left(1, vec![archived(chat("b1", 20)), chat("b2", 1)]);
    assert_eq!(ids(&merged(Some(&chats), &departed, false)), ["a1", "b2"]);
    assert_eq!(ids(&merged(Some(&chats), &departed, true)), ["b1", "a1"]);
}

#[test]
fn the_anchor_is_placed_among_the_rows_shown() {
    let chats = Snapshot {
        anchor: Anchor::Retained {
            group_id_hex: "a2".into(),
            index: 1,
        },
        ..window(1, vec![chat("a1", 10), chat("a2", 5)])
    };
    let shown = merged(Some(&chats), &left(1, vec![chat("b1", 7)]), false);
    assert_eq!(
        shown.anchor,
        Anchor::Retained {
            group_id_hex: "a2".into(),
            index: 2
        }
    );
}

#[test]
fn without_chats_there_are_only_the_left_groups_from_the_top() {
    let departed = more(
        true,
        true,
        left(1, vec![chat("b1", 20), archived(chat("b2", 1))]),
    );
    let shown = merged(None, &departed, false);
    assert_eq!(ids(&shown), ["b1"]);
    assert!(!shown.has_more_before && shown.has_more_after);
    assert_eq!(shown.anchor, Anchor::Top);
    assert_eq!(shown.view, app::ChatListView::Chats);
}

#[test]
fn the_nearest_chat_of_the_chats_own_is_below_first_then_above() {
    let chats = window(1, vec![chat("a1", 10), chat("a2", 5)]);
    let shown = merged(
        Some(&chats),
        &left(1, vec![chat("b1", 20), chat("b2", 7), chat("b3", 1)]),
        false,
    );
    assert_eq!(
        nearest_chat(&shown.rows, &chats, "a1").as_deref(),
        Some("a1")
    );
    assert_eq!(
        nearest_chat(&shown.rows, &chats, "b2").as_deref(),
        Some("a2")
    );
    assert_eq!(
        nearest_chat(&shown.rows, &chats, "b3").as_deref(),
        Some("a2")
    );
    assert_eq!(
        nearest_chat(&shown.rows, &chats, "b1").as_deref(),
        Some("a1")
    );
    assert_eq!(nearest_chat(&[], &window(1, vec![]), "b1"), None);
}

#[test]
fn a_tab_is_its_chats_with_the_left_groups_its_filter_matches() {
    let Shown {
        chats,
        left,
        archived,
    } = ChatsShown::Tab {
        tab: ChatsTab::Groups,
    }
    .windows();
    let filter =
        json!([{ "type": "not", "child": 1 }, { "type": "condition", "condition": "direct" }]);
    let wire = |query: Option<ChatListViewQuery>| {
        let query = query.expect("a query");
        (
            serde_json::to_value(query.view).expect("view"),
            serde_json::to_value(query.filter).expect("filter"),
        )
    };
    assert_eq!(wire(chats), (json!("chats"), filter.clone()));
    assert_eq!(wire(left), (json!("left"), filter));
    assert!(!archived);
    assert!(
        ChatsShown::Tab {
            tab: ChatsTab::Archived
        }
        .windows()
        .archived
    );
    let direct = wire(Some(ChatsTab::Direct.query()));
    assert_eq!(
        direct.1,
        json!([{ "type": "condition", "condition": "direct" }])
    );
    assert_eq!(
        wire(Some(ChatsTab::All.query())),
        (json!("chats"), json!([]))
    );
    assert_eq!(
        wire(Some(ChatsTab::Archived.query())),
        (json!("archived"), json!([]))
    );
    let found: ChatsShown =
        serde_json::from_value(json!({ "type": "found", "chats": null, "left": null }))
            .expect("what a search found");
    assert!(matches!(
        found.windows(),
        Shown {
            chats: None,
            left: None,
            archived: false
        }
    ));
}

/// A native window whose commands are written down and answered in turn.
#[derive(Clone)]
struct Asked {
    side: &'static str,
    asked: Arc<Mutex<Vec<String>>>,
    answers: Arc<Mutex<VecDeque<Snapshot>>>,
}

impl Asked {
    fn answer(&self, asked: String) -> Result<Snapshot, ChatListWindowError> {
        self.asked
            .lock()
            .expect("asked")
            .push(format!("{} {asked}", self.side));
        self.answers
            .lock()
            .expect("answers")
            .pop_front()
            .ok_or(ChatListWindowError::StaleWindow)
    }
}

impl NativeWindow for Asked {
    async fn page(
        &self,
        sequence: u64,
        direction: ChatListPageDirection,
        count: usize,
    ) -> Result<Snapshot, ChatListWindowError> {
        self.answer(format!("page {sequence} {direction:?} {count}"))
    }

    async fn set_visible_anchor(
        &self,
        sequence: u64,
        group_id_hex: &str,
    ) -> Result<Snapshot, ChatListWindowError> {
        self.answer(format!("anchor {sequence} {group_id_hex}"))
    }

    async fn return_to_top(&self, sequence: u64) -> Result<Snapshot, ChatListWindowError> {
        self.answer(format!("top {sequence}"))
    }
}

/// A native window's replacements, given by the test.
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

struct Opened {
    source: WithLeft<Replacements>,
    first: Snapshot,
    handle: WithLeftHandle<Asked>,
    asked: Arc<Mutex<Vec<String>>>,
    chats: (
        mpsc::UnboundedSender<Snapshot>,
        Arc<Mutex<VecDeque<Snapshot>>>,
    ),
    left: (
        mpsc::UnboundedSender<Snapshot>,
        Arc<Mutex<VecDeque<Snapshot>>>,
    ),
}

fn open(chats: Option<Snapshot>, departed: Snapshot) -> Opened {
    let asked = Arc::new(Mutex::new(Vec::new()));
    let side = |side, snapshot| {
        let (sender, receiver) = mpsc::unbounded_channel();
        let answers = Arc::new(Mutex::new(VecDeque::new()));
        let window = Asked {
            side,
            asked: asked.clone(),
            answers: answers.clone(),
        };
        (
            (Replacements(receiver), snapshot, window),
            (sender, answers),
        )
    };
    let (chats, chats_feed) = match chats {
        Some(snapshot) => {
            let (opened, feed) = side("chats", snapshot);
            (Some(opened), feed)
        }
        None => (None, side("chats", window(0, vec![])).1),
    };
    let (departed, left_feed) = side("left", departed);
    let (source, first, handle) = WithLeft::new(chats, departed, false);
    Opened {
        source,
        first,
        handle,
        asked,
        chats: chats_feed,
        left: left_feed,
    }
}

impl Opened {
    fn asked(&self) -> Vec<String> {
        std::mem::take(&mut *self.asked.lock().expect("asked"))
    }

    fn answer_chats(&self, snapshot: Snapshot) {
        self.chats.1.lock().expect("answers").push_back(snapshot);
    }

    fn answer_left(&self, snapshot: Snapshot) {
        self.left.1.lock().expect("answers").push_back(snapshot);
    }
}

#[tokio::test]
async fn the_merged_window_counts_its_own_sequences_and_names_both_windows() {
    let opened = open(
        Some(window(7, vec![chat("a1", 10)])),
        left(3, vec![chat("b1", 20)]),
    );
    assert_eq!(opened.first.sequence, 1);
    assert_eq!(opened.first.subscription_generation, "chats+left");
    assert_eq!(ids(&opened.first), ["b1", "a1"]);
    assert_eq!(
        Replacements::revision(&opened.first).map(|revision| revision.sequence),
        Some(1)
    );
}

#[tokio::test]
async fn paging_down_goes_to_the_chats_while_they_have_more_then_to_the_left_groups() {
    let opened = open(
        Some(more(false, true, window(7, vec![chat("a1", 10)]))),
        more(false, true, left(3, vec![])),
    );
    opened.answer_chats(window(8, vec![chat("a1", 10), chat("a2", 5)]));
    let second = opened
        .handle
        .page(1, ChatListPageDirection::Forward, 20)
        .await
        .expect("a page of chats");
    assert_eq!(opened.asked(), ["chats page 7 Forward 20"]);
    assert_eq!(second.sequence, 2);
    assert!(second.has_more_after, "the left groups have more");

    opened.answer_left(left(4, vec![chat("b1", 1)]));
    let third = opened
        .handle
        .page(2, ChatListPageDirection::Forward, 20)
        .await
        .expect("a page of left groups");
    assert_eq!(opened.asked(), ["left page 3 Forward 20"]);
    assert_eq!(ids(&third), ["a1", "a2", "b1"]);
    assert!(!third.has_more_after);

    opened.answer_chats(window(9, vec![chat("a1", 10)]));
    opened
        .handle
        .page(3, ChatListPageDirection::Backward, 20)
        .await
        .expect("a page up");
    assert_eq!(
        opened.asked(),
        ["chats page 8 Backward 20"],
        "up is always the chats'"
    );
}

#[tokio::test]
async fn a_sequence_the_merged_window_did_not_give_lately_is_stale() {
    let opened = open(Some(window(7, vec![])), left(3, vec![]));
    let stale = opened
        .handle
        .page(5, ChatListPageDirection::Forward, 20)
        .await;
    assert!(matches!(stale, Err(ChatListWindowError::StaleWindow)));
    assert!(opened.asked().is_empty(), "neither window is asked");
}

#[tokio::test]
async fn a_left_group_is_anchored_by_the_nearest_chat_below_it() {
    let opened = open(
        Some(window(7, vec![chat("a1", 10), chat("a2", 5)])),
        left(3, vec![chat("b1", 7)]),
    );
    opened.answer_chats(window(8, vec![chat("a1", 10), chat("a2", 5)]));
    let anchored = opened
        .handle
        .set_visible_anchor(1, "b1")
        .await
        .expect("anchored");
    assert_eq!(opened.asked(), ["chats anchor 7 a2"]);
    assert_eq!(anchored.sequence, 2);
}

#[tokio::test]
async fn with_only_left_groups_nothing_is_anchored_and_up_is_where_it_was() {
    let opened = open(None, left(3, vec![chat("b1", 7)]));
    let anchored = opened
        .handle
        .set_visible_anchor(1, "b1")
        .await
        .expect("unchanged");
    let up = opened
        .handle
        .page(1, ChatListPageDirection::Backward, 20)
        .await
        .expect("unchanged");
    assert!(opened.asked().is_empty());
    assert_eq!((anchored.sequence, up.sequence), (1, 1));
    assert_eq!(ids(&up), ["b1"]);
}

#[tokio::test]
async fn to_the_top_takes_both_windows_there() {
    let opened = open(
        Some(window(7, vec![chat("a1", 10)])),
        left(3, vec![chat("b1", 20)]),
    );
    opened.answer_chats(window(8, vec![chat("a0", 11), chat("a1", 10)]));
    opened.answer_left(left(4, vec![chat("b1", 20)]));
    let top = opened.handle.return_to_top(1).await.expect("at the top");
    let mut asked = opened.asked();
    asked.sort();
    assert_eq!(asked, ["chats top 7", "left top 3"]);
    assert_eq!(ids(&top), ["b1", "a0", "a1"]);
}

#[tokio::test]
async fn either_windows_replacement_is_merged_once() {
    let mut opened = open(
        Some(more(false, true, window(7, vec![chat("a1", 10)]))),
        left(3, vec![]),
    );
    opened
        .left
        .0
        .send(left(4, vec![chat("b1", 20)]))
        .expect("sent");
    let Received::Item(second) = opened.source.recv().await else {
        panic!("a replacement");
    };
    assert_eq!((second.sequence, ids(&second)), (2, vec!["b1", "a1"]));

    // A command gave the chats' replacement first: the window sends it once.
    opened.answer_chats(window(8, vec![chat("a0", 11), chat("a1", 10)]));
    let paged = opened
        .handle
        .page(2, ChatListPageDirection::Forward, 20)
        .await
        .expect("paged");
    assert_eq!(paged.sequence, 3);
    opened
        .chats
        .0
        .send(window(8, vec![chat("a0", 11), chat("a1", 10)]))
        .expect("sent");
    opened
        .chats
        .0
        .send(window(9, vec![chat("a1", 10)]))
        .expect("sent");
    let Received::Item(fourth) = opened.source.recv().await else {
        panic!("a replacement");
    };
    assert_eq!((fourth.sequence, ids(&fourth)), (4, vec!["b1", "a1"]));

    drop(opened.chats.0);
    assert!(matches!(opened.source.recv().await, Received::Ended(None)));
}
