// SPDX-License-Identifier: AGPL-3.0-only
//! The rules of the read marker, and when it marks. The cases are those of the page's tests of `createReadMarker`
//! (src/features/conversation/composer/readMarker.ts) before it moved.

use std::sync::{Arc, Mutex as StdMutex};

use super::*;
use crate::conversation::timeline::{tests::record, timeline_record};

/// Thirty rows received one second after the other, `m00` to `m29`.
fn rows() -> Vec<TimelineMessageRecord> {
    (0..30)
        .map(|index| {
            let mut row = record(&format!("m{index:02}"));
            row.source_message_id_hex = Some(row.message_id_hex.clone());
            row.timeline_at = 100 + index;
            timeline_record(&row, None)
        })
        .collect()
}

fn places(rows: &[TimelineMessageRecord]) -> Vec<(OrderKey, bool)> {
    rows.iter()
        .map(|row| {
            let key = OrderKey::of(row);
            let markable = can_be_marked(row, &key);
            (key, markable)
        })
        .collect()
}

fn ids(from: usize, to: usize) -> Vec<String> {
    (from..to).map(|index| format!("m{index:02}")).collect()
}

fn read(last: Option<&str>, unread: u32, first_unread: Option<&str>) -> ConversationOpenReadState {
    ConversationOpenReadState {
        last_read_message_id_hex: last.map(str::to_owned),
        unread_count: unread,
        first_unread_message_id_hex: first_unread.map(str::to_owned),
        ..ConversationOpenReadState::default()
    }
}

fn open() -> ChatMarker {
    let mut marker = ChatMarker::default();
    marker.opened();
    marker.update(places(&rows()), &read(None, 0, None), false);
    marker
}

/// Marks what is to be marked now, each as `how`; answers what was marked.
fn mark_all(marker: &mut ChatMarker, how: Marked) -> Vec<String> {
    let mut marked = Vec::new();
    while let Some(id) = marker.take() {
        marked.push(id);
        marker.done(how);
    }
    marked
}

#[test]
fn it_never_moves_back_also_behind_what_another_device_read() {
    let mut marker = open();
    marker.seen(ids(10, 15));
    assert_eq!(mark_all(&mut marker, Marked::Done), ["m14"]);
    marker.seen(ids(0, 5));
    assert!(mark_all(&mut marker, Marked::Done).is_empty());
    marker.update(places(&rows()), &read(Some("m20"), 0, None), false);
    marker.seen(ids(16, 18));
    assert!(mark_all(&mut marker, Marked::Done).is_empty());
    marker.seen(ids(19, 23));
    assert_eq!(mark_all(&mut marker, Marked::Done), ["m22"]);
}

#[test]
fn it_marks_nothing_that_may_be_before_what_was_read_outside_the_window() {
    let mut marker = open();
    let outside = "ff".repeat(32);
    marker.update(places(&rows()), &read(Some(&outside), 0, None), false);
    marker.seen(ids(0, 5));
    assert!(mark_all(&mut marker, Marked::Done).is_empty());
    // The first unread one says where it was.
    marker.update(
        places(&rows()),
        &read(Some(&outside), 3, Some("m10")),
        false,
    );
    marker.seen(ids(0, 5));
    assert!(mark_all(&mut marker, Marked::Done).is_empty());
    marker.seen(ids(8, 12));
    assert_eq!(mark_all(&mut marker, Marked::Done), ["m11"]);
}

#[test]
fn at_the_end_all_that_is_loaded_is_unread_when_the_first_unread_one_is_before_it() {
    let mut marker = open();
    let (outside, before) = ("ff".repeat(32), "fe".repeat(32));
    let state = read(Some(&outside), 90, Some(&before));
    marker.update(places(&rows()), &state, true);
    marker.seen(ids(0, 5));
    assert!(mark_all(&mut marker, Marked::Done).is_empty());
    marker.update(places(&rows()), &state, false);
    marker.seen(ids(0, 5));
    assert_eq!(mark_all(&mut marker, Marked::Done), ["m04"]);
}

#[test]
fn it_tries_five_times_and_then_waits_for_something_newer() {
    let mut marker = open();
    marker.seen(ids(0, 5));
    let tried = mark_all(&mut marker, Marked::Failed);
    assert_eq!(tried, vec!["m04".to_owned(); MAX_FAILED_ATTEMPTS as usize]);
    marker.seen(ids(0, 6));
    assert_eq!(mark_all(&mut marker, Marked::Done), ["m05"]);
}

#[test]
fn a_runtime_that_does_not_run_keeps_the_mark() {
    let mut marker = open();
    marker.seen(ids(0, 5));
    assert_eq!(marker.take().as_deref(), Some("m04"));
    assert!(marker.done(Marked::Unavailable));
    assert_eq!(mark_all(&mut marker, Marked::Done), ["m04"]);
}

#[test]
fn an_own_message_is_marked_once_it_is_delivered_though_nothing_on_the_screen_moved() {
    let mut marker = open();
    let mut shown = rows();
    let own = shown.last_mut().expect("a row");
    own.source_message_id_hex = None;
    own.direction = "sent".into();
    marker.update(places(&shown), &read(None, 0, None), false);
    marker.seen(ids(29, 30));
    assert!(mark_all(&mut marker, Marked::Done).is_empty());
    marker.update(places(&rows()), &read(None, 0, None), false);
    assert_eq!(mark_all(&mut marker, Marked::Done), ["m29"]);
}

#[test]
fn without_a_window_nothing_is_marked() {
    let mut marker = ChatMarker::default();
    assert!(!marker.seen(ids(0, 5)));
    assert!(marker.take().is_none());
    let mut marker = open();
    marker.opened();
    marker.closed();
    assert!(marker.seen(ids(0, 5)), "another window is open");
    marker.closed();
    assert!(!marker.seen(ids(0, 9)));
    // What was to be marked when it closed still is.
    assert_eq!(mark_all(&mut marker, Marked::Done), ["m04"]);
}

#[test]
fn what_counts_as_read() {
    let row = &rows()[0];
    let like = |change: &dyn Fn(&mut TimelineMessageRecord)| {
        let mut row = row.clone();
        change(&mut row);
        can_be_marked(&row, &OrderKey::of(&row))
    };
    assert!(like(&|_| {}));
    assert!(like(&|row| row.content = MessageContent::Poll));
    assert!(like(&|row| row.content = MessageContent::System));
    assert!(like(&|row| {
        row.content = MessageContent::Location {
            latitude: "1.000000".into(),
            longitude: "2.000000".into(),
        };
    }));
    assert!(!like(&|row| row.content = MessageContent::Hidden));
    assert!(!like(&|row| row.deleted = true));
    assert!(!like(&|row| {
        row.source_message_id_hex = None;
        row.source_epoch = None;
    }));
}

#[tokio::test(start_paused = true)]
async fn the_newest_message_seen_is_marked_once_for_a_burst_and_a_runtime_is_waited_for() {
    let marks = Arc::new(ReadMarks::default());
    marks.with("AB", |marker, _| {
        marker.opened();
        marker.update(places(&rows()), &read(None, 0, None), false);
    });
    let marked = Arc::new(StdMutex::new(Vec::new()));
    let unavailable = Arc::new(StdMutex::new(1));
    let begin = |ids: Vec<String>| {
        let start = marks.with("ab", |marker, marking| {
            let wanted = marker.seen(ids);
            let start = wanted && !*marking;
            *marking |= start;
            start
        });
        if start {
            let (marks, marked, unavailable) = (marks.clone(), marked.clone(), unavailable.clone());
            tokio::spawn(async move {
                marking(
                    &marks,
                    "ab",
                    |id| {
                        let (marked, unavailable) = (marked.clone(), unavailable.clone());
                        async move {
                            marked.lock().expect("marks").push(id);
                            let mut left = unavailable.lock().expect("unavailable");
                            if *left > 0 {
                                *left -= 1;
                                Marked::Unavailable
                            } else {
                                Marked::Done
                            }
                        }
                    },
                    || tokio::time::sleep(Duration::from_secs(1)),
                )
                .await;
            });
        }
    };
    begin(ids(0, 5));
    begin(ids(3, 9));
    begin(ids(1, 6));
    tokio::time::sleep(COALESCING - Duration::from_millis(1)).await;
    assert!(marked.lock().expect("marks").is_empty());
    tokio::time::sleep(Duration::from_millis(10)).await;
    // The runtime did not run: it is marked again once it does, not before.
    assert_eq!(*marked.lock().expect("marks"), ["m08"]);
    tokio::time::sleep(Duration::from_millis(900)).await;
    assert_eq!(*marked.lock().expect("marks"), ["m08"]);
    tokio::time::sleep(Duration::from_millis(200) + COALESCING).await;
    assert_eq!(*marked.lock().expect("marks"), ["m08", "m08"]);
    assert!(!marks.with("ab", |_, marking| *marking), "done");
}

/// The page compares the keys as text (`downArrow.ts`): the text sorts as the keys do.
#[test]
fn as_text_a_key_sorts_as_mdk_orders() {
    let key =
        |rank, primary, phase, at, id: &str| OrderKey(rank, primary, phase, at, id.to_owned());
    // Received, by epoch; what MDK recorded of the group first in its epoch; then by time and id; then the own ones that
    // were not delivered.
    let expected = [
        key(0, 900, 1, 900, "s"),
        key(1, 10, 0, 0, "z"),
        key(1, 10, 1, 1, "a"),
        key(1, 10, 1, 1, "b"),
        key(1, 10, 1, 20, "a"),
        key(1, 11, 1, 0, "m"),
        key(1, u64::MAX, 1, 0, "m"),
        key(2, 0, 1, 0, "m"),
    ];
    let mut sorted = expected.to_vec();
    sorted.reverse();
    sorted.sort();
    assert_eq!(sorted, expected);
    let mut texts: Vec<String> = expected.iter().rev().map(OrderKey::text).collect();
    texts.sort();
    assert_eq!(
        texts,
        expected.iter().map(OrderKey::text).collect::<Vec<_>>()
    );
}
