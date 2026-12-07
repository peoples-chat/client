// SPDX-License-Identifier: AGPL-3.0-only
// Translated from Pika (MIT) at dd226e2: crates/pika-marmot-runtime/src/call.rs (parse_call_signal, the envelope's
// fields) and rust/src/core/call_control.rs (which signal ends a call how). White Noise has no calls, nor a call log.
//! The call log: the account's calls of every chat, read from the call signals MDK keeps (kind 10, docs/calls.md). Each
//! call is one row: who called whom, voice or video, whether it was answered, when, and for how long. The signals are
//! read where they are stored and only the rows go across. The commands are in commands/calls.rs.

use std::collections::HashMap;

use marmot_app::{AppMessageQuery, AppMessageRecord};
use serde::{Deserialize, Serialize};
use specta::Type;

use super::machine::{CallDirection, reason};
use super::signal::{Body, KIND, Signal};
use crate::ipc::redact;

/// Rows a page of the log has when the front end asks for none in particular, and at most.
pub const DEFAULT_ROWS: u32 = 50;
pub const MAX_ROWS: u32 = 200;

/// How a call went, for this account.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum CallLogOutcome {
    /// Taken: by the other person (outgoing) or by one of this account's devices (incoming).
    Answered,
    /// Incoming and not taken: it rang out, the caller stopped first, or this account was busy.
    Missed,
    /// Incoming and declined on one of this account's devices.
    Declined,
    /// Outgoing and not taken: it rang out, the caller stopped, or the other person declined or was busy.
    NotAnswered,
}

/// One call of the log.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CallLogEntry {
    pub call_id: String,
    /// The chat the call was in.
    pub group_id_hex: String,
    pub direction: CallDirection,
    pub video: bool,
    pub outcome: CallLogOutcome,
    /// When the invite was sent, in milliseconds since the Unix epoch, by the caller's clock.
    #[specta(type = u32)] // a number in TypeScript, as `EpochMs`
    pub started_at_ms: i64,
    /// From the accept to the end, in whole seconds; none for a call that was not taken or whose end is not known.
    pub duration_secs: Option<u32>,
    /// The other person, when one of their signals is known: the caller of an incoming call, the one who answered an
    /// outgoing one.
    pub peer_account_id_hex: Option<String>,
}
redact!(CallLogEntry);

/// Where a page of the log goes on: the row it ends with.
#[derive(Clone, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CallLogCursor {
    #[specta(type = u32)]
    pub started_at_ms: i64,
    pub call_id: String,
}
redact!(CallLogCursor);

/// Which rows a page has.
#[derive(Clone, Default, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct CallLogQuery {
    /// One chat's calls (the desktop's Recent calls); every chat's when absent.
    pub group_id_hex: Option<String>,
    /// Only missed calls (the Missed chip).
    pub missed_only: bool,
    /// The rows after this one; the newest when absent.
    pub after: Option<CallLogCursor>,
    /// How many rows: 50 when absent, 200 at most.
    pub limit: Option<u32>,
}
redact!(CallLogQuery);

/// A page of the log, the newest call first.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CallLogPage {
    pub entries: Vec<CallLogEntry>,
    /// What to ask with for the next page; none at the end of the log.
    pub next: Option<CallLogCursor>,
}
redact!(CallLogPage);

/// A call signal as MDK keeps it.
#[derive(Clone)]
pub struct StoredSignal {
    pub group_id_hex: String,
    pub sender: String,
    pub content: String,
}

/// What is known of one call from its signals.
#[derive(Default)]
struct Gathered {
    /// Who rang, when, voice or video, and whether it is a group call (#1013).
    invite: Option<(String, i64, bool, bool)>,
    /// (sender, time) of every accept, reject and end.
    accepts: Vec<(String, i64)>,
    rejects: Vec<(String, i64, String)>,
    ends: Vec<(String, i64)>,
    others: Vec<String>,
}

/// The log of the signals `signals`, as seen by the account `me`: one row per call whose invite is known, the newest
/// first (by the invite's time, then the call's id). Signals that are not call signals, of unknown types, and those of a
/// call without its invite are left out.
pub fn entries(me: &str, signals: impl IntoIterator<Item = StoredSignal>) -> Vec<CallLogEntry> {
    let me = me.to_ascii_lowercase();
    let mut calls: HashMap<(String, String), Gathered> = HashMap::new();
    for stored in signals {
        let Some(Signal {
            call_id,
            ts_ms,
            body,
        }) = Signal::parse(&stored.content)
        else {
            continue;
        };
        let sender = stored.sender.to_ascii_lowercase();
        let call = calls
            .entry((stored.group_id_hex.to_ascii_lowercase(), call_id))
            .or_default();
        if sender != me {
            call.others.push(sender.clone());
        }
        match body {
            // The first invite counts: a second one with a known id is a duplicate (docs/calls.md), or a "Ring again"
            // (#1067). A member added after the first invite sees only the ring again: it stands for the call.
            Body::Invite { video, group, .. } => {
                if call.invite.as_ref().is_none_or(|(_, at, _, _)| ts_ms < *at) {
                    call.invite = Some((sender, ts_ms, video, group));
                }
            }
            Body::Accept => call.accepts.push((sender, ts_ms)),
            Body::Reject { reason } => call.rejects.push((sender, ts_ms, reason)),
            Body::End { .. } => call.ends.push((sender, ts_ms)),
            Body::Offer { .. } | Body::Answer { .. } | Body::Candidates { .. } => {}
        }
    }
    let mut rows: Vec<CallLogEntry> = calls
        .into_iter()
        .filter_map(|((group_id_hex, call_id), call)| entry(&me, group_id_hex, call_id, call))
        .collect();
    rows.sort_by(|a, b| {
        b.started_at_ms
            .cmp(&a.started_at_ms)
            .then_with(|| b.call_id.cmp(&a.call_id))
    });
    rows
}

fn entry(me: &str, group_id_hex: String, call_id: String, call: Gathered) -> Option<CallLogEntry> {
    let (caller, started_at_ms, video, group) = call.invite?;
    let direction = if caller == me {
        CallDirection::Outgoing
    } else {
        CallDirection::Incoming
    };
    // Who may answer: the callee's side. For an incoming call that is this account (any of its devices); for an
    // outgoing one, anybody else in the chat.
    let answers = |sender: &str| match direction {
        CallDirection::Incoming => sender == me,
        CallDirection::Outgoing => sender != me,
    };
    let accepted = call
        .accepts
        .iter()
        .filter(|(sender, _)| answers(sender))
        .map(|(_, at)| *at)
        .min();
    let rejected = call
        .rejects
        .iter()
        .filter(|(sender, _, _)| answers(sender))
        .min_by_key(|(_, at, _)| *at);
    let outcome = match (direction, accepted, rejected) {
        (_, Some(_), _) => CallLogOutcome::Answered,
        (CallDirection::Incoming, None, Some((_, _, why))) if why == reason::DECLINED => {
            CallLogOutcome::Declined
        }
        (CallDirection::Incoming, None, _) => CallLogOutcome::Missed,
        (CallDirection::Outgoing, None, _) => CallLogOutcome::NotAnswered,
    };
    // A call of two is over at its first end; a group call (#1013) goes on while anyone is in it, so at its last.
    let duration_secs = accepted.and_then(|from| {
        let ends = call.ends.iter().map(|(_, at)| *at).filter(|at| *at >= from);
        let to = if group { ends.max() } else { ends.min() }?;
        u32::try_from((to - from) / 1000).ok()
    });
    let peer_account_id_hex = match direction {
        CallDirection::Incoming => Some(caller),
        CallDirection::Outgoing => call.others.into_iter().next(),
    };
    Some(CallLogEntry {
        call_id,
        group_id_hex,
        direction,
        video,
        outcome,
        started_at_ms,
        duration_secs,
        peer_account_id_hex,
    })
}

/// Whether a row is one of the Missed chip's.
pub fn is_missed(entry: &CallLogEntry) -> bool {
    entry.outcome == CallLogOutcome::Missed
}

/// The page of `rows` (the whole log, newest first) that `query` asks for.
pub fn page(rows: Vec<CallLogEntry>, query: &CallLogQuery) -> CallLogPage {
    let limit = query.limit.unwrap_or(DEFAULT_ROWS).clamp(1, MAX_ROWS) as usize;
    let group = query
        .group_id_hex
        .as_deref()
        .map(str::to_ascii_lowercase)
        .filter(|group| !group.is_empty());
    let after = query.after.as_ref();
    let mut matching = rows.into_iter().filter(|entry| {
        group
            .as_ref()
            .is_none_or(|group| entry.group_id_hex == *group)
            && (!query.missed_only || is_missed(entry))
            && after.is_none_or(|cursor| {
                (entry.started_at_ms, entry.call_id.as_str())
                    < (cursor.started_at_ms, cursor.call_id.as_str())
            })
    });
    let entries: Vec<CallLogEntry> = matching.by_ref().take(limit).collect();
    let next = match (matching.next(), entries.last()) {
        (Some(_), Some(last)) => Some(CallLogCursor {
            started_at_ms: last.started_at_ms,
            call_id: last.call_id.clone(),
        }),
        _ => None,
    };
    CallLogPage { entries, next }
}

/// What MDK is asked for: every call signal the account keeps, of one chat or of all. Only signals: MDK filters by
/// kind, so the chats' messages are never read.
pub fn signal_query(group_id_hex: Option<&str>) -> AppMessageQuery {
    AppMessageQuery {
        group_id_hex: group_id_hex.map(str::to_ascii_lowercase),
        kinds: Some(vec![u64::from(KIND)]),
        limit: None,
    }
}

/// The signals of MDK's records.
pub fn stored(records: &[AppMessageRecord]) -> Vec<StoredSignal> {
    records
        .iter()
        .filter(|record| super::is_call_signal(record.kind))
        .map(|record| StoredSignal {
            group_id_hex: record.group_id_hex.clone(),
            sender: record.sender.clone(),
            content: record.plaintext.clone(),
        })
        .collect()
}

/// The page `query` asks for of the log of the account `me`, from MDK's records read with `read`.
pub fn read_page<E>(
    read: impl FnOnce(AppMessageQuery) -> Result<Vec<AppMessageRecord>, E>,
    me: &str,
    query: &CallLogQuery,
) -> Result<CallLogPage, E> {
    let group = query
        .group_id_hex
        .as_deref()
        .filter(|group| !group.trim().is_empty());
    let records = read(signal_query(group))?;
    Ok(page(entries(me, stored(&records)), query))
}

#[cfg(test)]
#[path = "history_tests.rs"]
mod tests;
