// SPDX-License-Identifier: AGPL-3.0-only
// The call log's rules (docs/calls.md, "The call log"), over signals in Pika's envelope (crates/pika-marmot-runtime/src/
// call.rs at dd226e2).
//! Which row each call becomes, in which order, and how the log is paged.

use super::*;
use crate::calls::signal::{Body, Signal};

const ME: &str = "aa";
const ANA: &str = "bb";
const DIRECT: &str = "c1";
const OTHER: &str = "c2";

fn signal(group: &str, sender: &str, call_id: &str, ts_ms: i64, body: Body) -> StoredSignal {
    StoredSignal {
        group_id_hex: group.to_owned(),
        sender: sender.to_owned(),
        content: Signal {
            call_id: call_id.to_owned(),
            ts_ms,
            body,
        }
        .to_json(),
    }
}

fn invite(group: &str, sender: &str, call_id: &str, ts_ms: i64, video: bool) -> StoredSignal {
    signal(
        group,
        sender,
        call_id,
        ts_ms,
        Body::Invite {
            video,
            group: false,
            in_call: Vec::new(),
        },
    )
}

#[test]
fn a_group_call_lasts_from_the_first_accept_to_the_last_end() {
    // #1013: Ana leaving first does not end it; the call goes on until the last one in it leaves.
    let group_invite = signal(
        DIRECT,
        ME,
        "g1",
        1_000,
        Body::Invite {
            video: true,
            group: true,
            in_call: Vec::new(),
        },
    );
    let row = only(vec![
        group_invite,
        accept(ANA, "g1", 2_000),
        accept("cc", "g1", 3_000),
        end(ANA, "g1", 32_000, "user_hangup"),
        end(ME, "g1", 62_000, "user_hangup"),
        end("cc", "g1", 92_000, "user_hangup"),
    ]);
    assert_eq!(row.outcome, CallLogOutcome::Answered);
    assert_eq!(row.duration_secs, Some(90));
}

fn accept(sender: &str, call_id: &str, ts_ms: i64) -> StoredSignal {
    signal(DIRECT, sender, call_id, ts_ms, Body::Accept)
}

fn reject(sender: &str, call_id: &str, ts_ms: i64, reason: &str) -> StoredSignal {
    let reason = reason.to_owned();
    signal(DIRECT, sender, call_id, ts_ms, Body::Reject { reason })
}

fn end(sender: &str, call_id: &str, ts_ms: i64, reason: &str) -> StoredSignal {
    let reason = reason.to_owned();
    signal(DIRECT, sender, call_id, ts_ms, Body::End { reason })
}

fn only(signals: Vec<StoredSignal>) -> CallLogEntry {
    let mut rows = entries(ME, signals);
    assert_eq!(rows.len(), 1, "{rows:?}");
    rows.remove(0)
}

#[test]
fn an_outgoing_call_that_was_answered_has_its_length_from_the_accept_to_the_end() {
    let row = only(vec![
        invite(DIRECT, ME, "k1", 1_000, false),
        accept(ANA, "k1", 4_000),
        signal(
            DIRECT,
            ME,
            "k1",
            5_000,
            Body::Offer {
                to: None,
                sdp: "v=0".into(),
                candidates: vec![],
            },
        ),
        end(ME, "k1", 4_000 + 12 * 60_000 + 900, "user_hangup"),
    ]);
    assert_eq!(
        row,
        CallLogEntry {
            call_id: "k1".into(),
            group_id_hex: DIRECT.into(),
            direction: CallDirection::Outgoing,
            video: false,
            outcome: CallLogOutcome::Answered,
            started_at_ms: 1_000,
            duration_secs: Some(12 * 60),
            peer_account_id_hex: Some(ANA.into()),
        }
    );
}

#[test]
fn an_incoming_video_call_taken_here_or_on_another_device_is_answered() {
    let row = only(vec![
        invite(DIRECT, ANA, "k1", 1_000, true),
        accept(ME, "k1", 3_000),
        end(ANA, "k1", 63_000, "user_hangup"),
    ]);
    assert_eq!(row.direction, CallDirection::Incoming);
    assert!(row.video);
    assert_eq!(row.outcome, CallLogOutcome::Answered);
    assert_eq!(row.duration_secs, Some(60));
    assert_eq!(row.peer_account_id_hex.as_deref(), Some(ANA));
}

#[test]
fn an_incoming_call_that_rang_out_or_was_stopped_or_found_this_account_busy_is_missed() {
    for last in [
        end(ANA, "k1", 31_000, "timeout"),
        end(ANA, "k1", 5_000, "user_hangup"),
        reject(ME, "k1", 1_100, "busy"),
    ] {
        let row = only(vec![invite(DIRECT, ANA, "k1", 1_000, false), last]);
        assert_eq!(row.outcome, CallLogOutcome::Missed);
        assert_eq!(row.duration_secs, None);
        assert!(is_missed(&row));
    }
    // Nothing after the invite is known, as after the app was away: it was not taken.
    let row = only(vec![invite(DIRECT, ANA, "k1", 1_000, false)]);
    assert_eq!(row.outcome, CallLogOutcome::Missed);
}

#[test]
fn an_incoming_call_declined_on_one_of_this_accounts_devices_is_declined_not_missed() {
    let row = only(vec![
        invite(DIRECT, ANA, "k1", 1_000, false),
        reject(ME, "k1", 2_000, "declined"),
    ]);
    assert_eq!(row.outcome, CallLogOutcome::Declined);
    assert!(!is_missed(&row));
}

#[test]
fn an_outgoing_call_nobody_took_is_not_answered_and_never_missed() {
    for last in [
        end(ME, "k1", 31_000, "timeout"),
        end(ME, "k1", 3_000, "user_hangup"),
        reject(ANA, "k1", 2_000, "declined"),
        reject(ANA, "k1", 2_000, "busy"),
    ] {
        let row = only(vec![invite(DIRECT, ME, "k1", 1_000, false), last]);
        assert_eq!(row.direction, CallDirection::Outgoing);
        assert_eq!(row.outcome, CallLogOutcome::NotAnswered);
        assert!(!is_missed(&row));
    }
    // Nobody else spoke: the other person is not known from the signals.
    let row = only(vec![invite(DIRECT, ME, "k1", 1_000, false)]);
    assert_eq!(row.peer_account_id_hex, None);
}

#[test]
fn only_the_callees_side_can_answer_a_call() {
    // The caller's own accept of its outgoing call, or the caller's accept of the call that rings here, is out of turn.
    let row = only(vec![
        invite(DIRECT, ME, "k1", 1_000, false),
        accept(ME, "k1", 2_000),
    ]);
    assert_eq!(row.outcome, CallLogOutcome::NotAnswered);
    let row = only(vec![
        invite(DIRECT, ANA, "k1", 1_000, false),
        accept(ANA, "k1", 2_000),
    ]);
    assert_eq!(row.outcome, CallLogOutcome::Missed);
}

#[test]
fn a_taken_call_without_a_known_end_has_no_length() {
    let row = only(vec![
        invite(DIRECT, ME, "k1", 1_000, false),
        accept(ANA, "k1", 2_000),
    ]);
    assert_eq!(row.outcome, CallLogOutcome::Answered);
    assert_eq!(row.duration_secs, None);
}

#[test]
fn signals_without_their_invite_others_and_foreign_ones_are_left_out() {
    let mut pika = invite(DIRECT, ANA, "k2", 2_000, false);
    pika.content = pika.content.replace("pika.call", "other.call");
    let chat = StoredSignal {
        group_id_hex: DIRECT.into(),
        sender: ANA.into(),
        content: "Hello".into(),
    };
    let rows = entries(
        ME,
        vec![
            accept(ANA, "k1", 2_000),
            end(ME, "k1", 3_000, "user_hangup"),
            pika,
            chat,
        ],
    );
    assert_eq!(rows, []);
}

#[test]
fn a_duplicate_invite_is_one_call_and_the_same_id_in_another_chat_is_another() {
    let rows = entries(
        ME,
        vec![
            invite(DIRECT, ANA, "k1", 1_000, false),
            invite(DIRECT, ANA, "k1", 1_500, true),
            invite(OTHER, ANA, "k1", 1_000, false),
        ],
    );
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|row| !row.video));
}

#[test]
fn senders_and_chats_are_matched_whatever_their_case() {
    let rows = entries(
        "AA",
        vec![
            invite("C1", "AA", "k1", 1_000, false),
            signal("c1", "BB", "k1", 2_000, Body::Accept),
        ],
    );
    assert_eq!(rows[0].group_id_hex, "c1");
    assert_eq!(rows[0].direction, CallDirection::Outgoing);
    assert_eq!(rows[0].outcome, CallLogOutcome::Answered);
}

fn log_of(count: i64) -> Vec<CallLogEntry> {
    let signals = (0..count).flat_map(|n| {
        let id = format!("k{n:03}");
        let group = if n % 2 == 0 { DIRECT } else { OTHER };
        let mut call = vec![invite(
            group,
            if n % 3 == 0 { ANA } else { ME },
            &id,
            n * 1_000,
            false,
        )];
        if n % 3 == 0 && n % 2 == 0 {
            call.push(signal(
                group,
                ANA,
                &id,
                n * 1_000 + 30_000,
                Body::End {
                    reason: "timeout".into(),
                },
            ));
        }
        call
    });
    entries(ME, signals)
}

#[test]
fn the_log_is_newest_first_and_ties_go_by_the_calls_id() {
    let rows = entries(
        ME,
        vec![
            invite(DIRECT, ANA, "a", 1_000, false),
            invite(DIRECT, ANA, "b", 1_000, false),
            invite(DIRECT, ANA, "c", 5_000, false),
        ],
    );
    let ids: Vec<&str> = rows.iter().map(|row| row.call_id.as_str()).collect();
    assert_eq!(ids, ["c", "b", "a"]);
}

#[test]
fn pages_follow_each_other_without_gaps_or_repeats() {
    let rows = log_of(7);
    let mut query = CallLogQuery {
        limit: Some(3),
        ..CallLogQuery::default()
    };
    let mut seen = Vec::new();
    let mut pages = 0;
    loop {
        let got = page(rows.clone(), &query);
        pages += 1;
        seen.extend(got.entries.iter().map(|row| row.call_id.clone()));
        match got.next {
            Some(next) => query.after = Some(next),
            None => break,
        }
    }
    assert_eq!(pages, 3);
    let all: Vec<String> = rows.iter().map(|row| row.call_id.clone()).collect();
    assert_eq!(seen, all);
}

#[test]
fn a_page_that_ends_the_log_has_no_next() {
    let got = page(
        log_of(3),
        &CallLogQuery {
            limit: Some(3),
            ..CallLogQuery::default()
        },
    );
    assert_eq!(got.entries.len(), 3);
    assert_eq!(got.next, None);
}

#[test]
fn the_missed_chip_and_one_chat_narrow_the_log() {
    let missed = page(
        log_of(12),
        &CallLogQuery {
            missed_only: true,
            ..CallLogQuery::default()
        },
    );
    assert!(!missed.entries.is_empty());
    assert!(missed.entries.iter().all(is_missed));
    let one = page(
        log_of(12),
        &CallLogQuery {
            group_id_hex: Some(OTHER.to_uppercase()),
            ..CallLogQuery::default()
        },
    );
    assert_eq!(one.entries.len(), 6);
    assert!(one.entries.iter().all(|row| row.group_id_hex == OTHER));
}

#[test]
fn a_page_has_fifty_rows_unless_asked_for_from_one_to_two_hundred() {
    let rows = log_of(250);
    assert_eq!(
        page(rows.clone(), &CallLogQuery::default()).entries.len(),
        50
    );
    let none = CallLogQuery {
        limit: Some(0),
        ..CallLogQuery::default()
    };
    assert_eq!(page(rows.clone(), &none).entries.len(), 1);
    let many = CallLogQuery {
        limit: Some(1_000),
        ..CallLogQuery::default()
    };
    assert_eq!(page(rows, &many).entries.len(), 200);
}

#[test]
fn mdk_is_asked_for_call_signals_only() {
    let query = signal_query(Some("C1"));
    assert_eq!(query.kinds, Some(vec![10]));
    assert_eq!(query.group_id_hex.as_deref(), Some("c1"));
    assert_eq!(query.limit, None);
    assert_eq!(signal_query(None).group_id_hex, None);
}
