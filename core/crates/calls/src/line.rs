// SPDX-License-Identifier: AGPL-3.0-only
// The line a call that is over leaves in its chat (#997, design audit P6). Read from the call's signals in the window
// (signal.rs, Pika's envelope from rust/src/core/call_control.rs at dd226e2); Pika and White Noise draw no such line.
//! A call's signals are no rows of the chat (docs/calls.md). Once a call is over, its first `call.end` or `call.reject`
//! stands for it as one line: who rang, voice or video, and whether it was taken, declined or missed, with how long it
//! lasted. The other signals stay out.

use std::collections::HashMap;

use serde::Serialize;
use specta::Type;

use super::signal::{Body, Signal};

/// How a call that is over went.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum CallOutcome {
    /// It was taken (on any of the callee's devices), and then ended.
    Answered,
    /// The callee declined it.
    Declined,
    /// Nobody took it: it rang out, the caller stopped, or the callee was in another call.
    Missed,
}

/// The line of a call that is over.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CallLine {
    pub call_id: String,
    /// Who rang: the account that sent `call.invite`.
    pub caller: String,
    pub video: bool,
    pub outcome: CallOutcome,
    /// From `call.accept` to the end, by the senders' clocks, in whole seconds. Only of an answered call.
    pub duration_secs: Option<u32>,
}

/// A row of the window that is a call signal.
pub struct SignalRow<'a> {
    pub index: usize,
    pub sender: &'a str,
    pub content: &'a str,
}

#[derive(Default)]
struct Seen {
    /// Who rang, voice or video, and whether it is a group call.
    invite: Option<(String, bool, bool)>,
    accepted_ms: Option<i64>,
    /// Everyone who took it.
    accepters: Vec<String>,
    /// The first `call.end` or `call.reject`: its row, its time, and the reason of a reject.
    over: Option<(usize, i64, Option<String>)>,
    /// Every `call.end`: its row, its time, who sent it, and why.
    ends: Vec<(usize, i64, String, String)>,
}

impl Seen {
    /// A group call (#1013) is over once everyone who was in it left: the caller, and each who took it. Its line stands
    /// at the `call.end` that made it so; it was answered when anyone took it, declined when the caller ended it because
    /// everyone declined, and missed otherwise.
    fn group_over(&self, caller: &str) -> Option<(usize, i64, Option<String>)> {
        let mut left: Vec<&str> = Vec::new();
        let everyone_left = |left: &[&str]| {
            std::iter::once(caller)
                .chain(self.accepters.iter().map(String::as_str))
                .all(|joined| left.contains(&joined))
        };
        for (index, ts_ms, sender, _) in &self.ends {
            left.push(sender);
            if everyone_left(&left) {
                let callers_reason = self
                    .ends
                    .iter()
                    .find(|(_, _, sender, _)| sender == caller)
                    .map(|(_, _, _, reason)| reason.clone());
                return Some((*index, *ts_ms, callers_reason));
            }
        }
        None
    }
}

/// For each call in `rows` (oldest first) that is over and whose invite is among them: the index of the row that stands
/// for it, with its line. A call still live, or whose invite is not in the window, has none.
pub fn call_lines<'a>(rows: impl IntoIterator<Item = SignalRow<'a>>) -> HashMap<usize, CallLine> {
    let mut calls: HashMap<String, Seen> = HashMap::new();
    for row in rows {
        let Some(signal) = Signal::parse(row.content) else {
            continue;
        };
        let Signal {
            call_id,
            ts_ms,
            body,
        } = signal;
        let sender = row.sender.to_ascii_lowercase();
        let seen = calls.entry(call_id).or_default();
        match body {
            // The first invite: a "Ring again" (#1067) under the same id comes later and changes nothing here.
            Body::Invite { video, group, .. } => {
                seen.invite.get_or_insert((sender, video, group));
            }
            Body::Accept => {
                seen.accepted_ms.get_or_insert(ts_ms);
                seen.accepters.push(sender);
            }
            Body::Reject { reason } => {
                seen.over.get_or_insert((row.index, ts_ms, Some(reason)));
            }
            Body::End { reason } => {
                seen.over.get_or_insert((row.index, ts_ms, None));
                seen.ends.push((row.index, ts_ms, sender, reason));
            }
            Body::Offer { .. } | Body::Answer { .. } | Body::Candidates { .. } => {}
        }
    }
    calls
        .into_iter()
        .filter_map(|(call_id, seen)| {
            let (caller, video, group) = seen.invite.clone()?;
            let (index, over_ms, rejected) = if group {
                seen.group_over(&caller)?
            } else {
                seen.over.clone()?
            };
            // An invite in a group is refused without ringing: no line of a call that never was one.
            if rejected.as_deref() == Some("unsupported_group") {
                return None;
            }
            let (outcome, duration_secs) = match (seen.accepted_ms, rejected.as_deref()) {
                (Some(accepted), _) => {
                    let ms = over_ms.saturating_sub(accepted).max(0);
                    let secs = u32::try_from((ms + 500) / 1000).unwrap_or(u32::MAX);
                    (CallOutcome::Answered, Some(secs))
                }
                (None, Some("declined")) => (CallOutcome::Declined, None),
                (None, _) => (CallOutcome::Missed, None),
            };
            Some((
                index,
                CallLine {
                    call_id,
                    caller,
                    video,
                    outcome,
                    duration_secs,
                },
            ))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ANA: &str = "aa";
    const BO: &str = "BB";

    const SDP: &str = r#"{"sdp":"v=0","candidates":[]}"#;

    /// Rows of (sender, call id, type, `ts_ms`, body), or (sender, "", "", 0, content) for a content that is no envelope.
    fn lines(rows: &[(&str, &str, &str, i64, &str)]) -> HashMap<usize, CallLine> {
        let contents: Vec<String> = rows
            .iter()
            .map(|&(_, call_id, kind, ts_ms, body)| {
                if kind.is_empty() {
                    return body.to_owned();
                }
                let body: serde_json::Value = serde_json::from_str(body).expect("a body");
                serde_json::json!({
                    "v": 1, "ns": "pika.call", "type": kind, "call_id": call_id, "ts_ms": ts_ms, "body": body
                })
                .to_string()
            })
            .collect();
        call_lines(
            rows.iter()
                .zip(&contents)
                .enumerate()
                .map(|(index, (row, content))| SignalRow {
                    index,
                    sender: row.0,
                    content,
                }),
        )
    }

    #[test]
    fn an_answered_call_is_one_line_at_its_end_with_how_long_it_lasted() {
        let found = lines(&[
            (ANA, "c1", "call.invite", 1_000, r#"{"video":true}"#),
            (BO, "c1", "call.accept", 5_000, "{}"),
            (ANA, "c1", "call.offer", 5_100, SDP),
            (BO, "c1", "call.answer", 5_200, SDP),
            (BO, "c1", "call.end", 257_400, r#"{"reason":"user_hangup"}"#),
        ]);
        assert_eq!(found.len(), 1);
        assert_eq!(
            found.get(&4),
            Some(&CallLine {
                call_id: "c1".into(),
                caller: "aa".into(),
                video: true,
                outcome: CallOutcome::Answered,
                duration_secs: Some(252),
            })
        );
    }

    #[test]
    fn a_call_nobody_took_is_missed_and_a_declined_one_declined() {
        let found = lines(&[
            (ANA, "rang-out", "call.invite", 0, r#"{"video":false}"#),
            (BO, "refused", "call.invite", 10, "{}"),
            (
                ANA,
                "refused",
                "call.reject",
                20,
                r#"{"reason":"declined"}"#,
            ),
            (
                ANA,
                "rang-out",
                "call.end",
                30_000,
                r#"{"reason":"timeout"}"#,
            ),
            // Both sides send `call.end {timeout}`: the first stands for the call.
            (
                BO,
                "rang-out",
                "call.end",
                30_001,
                r#"{"reason":"timeout"}"#,
            ),
            (BO, "busy", "call.invite", 40_000, "{}"),
            (ANA, "busy", "call.reject", 40_001, r#"{"reason":"busy"}"#),
        ]);
        assert_eq!(found.len(), 3);
        let rang_out = found.get(&3).expect("the first end");
        assert_eq!(
            (rang_out.call_id.as_str(), rang_out.outcome),
            ("rang-out", CallOutcome::Missed)
        );
        assert_eq!(rang_out.duration_secs, None);
        let refused = found.get(&2).expect("the reject");
        assert_eq!(
            (refused.caller.as_str(), refused.outcome),
            ("bb", CallOutcome::Declined)
        );
        assert_eq!(
            found.get(&6).map(|line| line.outcome),
            Some(CallOutcome::Missed)
        );
    }

    const CY: &str = "cc";
    const GROUP_INVITE: &str = r#"{"video":false,"group":true}"#;
    const HANGUP: &str = r#"{"reason":"user_hangup"}"#;

    #[test]
    fn a_group_call_is_one_line_once_everyone_who_was_in_it_left() {
        let rows = [
            (ANA, "g", "call.invite", 0, GROUP_INVITE),
            (BO, "g", "call.accept", 1_000, "{}"),
            (CY, "g", "call.accept", 2_000, "{}"),
            // Ana leaves: Bo and Cy go on, and the call has no line yet.
            (ANA, "g", "call.end", 60_000, HANGUP),
            (CY, "g", "call.end", 90_000, HANGUP),
            (BO, "g", "call.end", 121_000, HANGUP),
        ];
        assert!(lines(&rows[..4]).is_empty(), "still going on");
        assert!(lines(&rows[..5]).is_empty(), "Bo is still in it");
        let found = lines(&rows);
        assert_eq!(
            found.get(&5),
            Some(&CallLine {
                call_id: "g".into(),
                caller: "aa".into(),
                video: false,
                outcome: CallOutcome::Answered,
                duration_secs: Some(120),
            })
        );
        assert_eq!(found.len(), 1);
    }

    #[test]
    fn a_group_call_nobody_took_is_missed_and_one_everyone_declined_declined() {
        let found = lines(&[
            (ANA, "nobody", "call.invite", 0, GROUP_INVITE),
            // One declining does not end it: the caller still rings the others.
            (BO, "nobody", "call.reject", 10, r#"{"reason":"declined"}"#),
            (ANA, "nobody", "call.end", 30_000, r#"{"reason":"timeout"}"#),
            (ANA, "all", "call.invite", 40_000, GROUP_INVITE),
            (BO, "all", "call.reject", 40_010, r#"{"reason":"declined"}"#),
            (CY, "all", "call.reject", 40_020, r#"{"reason":"declined"}"#),
            (ANA, "all", "call.end", 40_030, r#"{"reason":"declined"}"#),
        ]);
        assert_eq!(found.len(), 2);
        assert_eq!(found.get(&2).map(|l| l.outcome), Some(CallOutcome::Missed));
        assert_eq!(
            found.get(&6).map(|l| l.outcome),
            Some(CallOutcome::Declined)
        );
    }

    #[test]
    fn a_live_call_a_call_without_its_invite_and_other_content_have_no_line() {
        let found = lines(&[
            (ANA, "live", "call.invite", 0, "{}"),
            (BO, "live", "call.accept", 10, "{}"),
            (BO, "earlier", "call.end", 20, r#"{"reason":"user_hangup"}"#),
            (BO, "group", "call.invite", 30, "{}"),
            (
                ANA,
                "group",
                "call.reject",
                40,
                r#"{"reason":"unsupported_group"}"#,
            ),
            (ANA, "", "", 0, "not a signal"),
            (ANA, "new", "call.ring-twice", 50, "{}"),
        ]);
        assert!(found.is_empty());
    }
}
