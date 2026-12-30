// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls. Design audit P3 (boards 1.8.8, 1.7.2): "Missed call from {name}". The outcome is the page's
// call machine's `missed` (src/features/calls/machine.ts, `terminalPhaseOf`), whose reasons are Pika's
// (rust/src/core/call_control.rs at dd226e2).
//! Which calls were missed, as the account's calls change: an incoming call that rang here and ended without being
//! taken, because it rang out or the caller stopped it. One that was declined, taken (here or on another device), never
//! rang (busy, or an old invite heard late) or failed is not. No I/O: the calls module feeds it the call list.

use std::collections::HashSet;

use super::machine::reason;
use super::{CallDirection, CallList, CallState};

/// A call that rang here and that nobody took.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MissedCall {
    pub call_id: String,
    pub group_id_hex: String,
    /// The caller.
    pub peer_account_id_hex: String,
    pub video: bool,
    /// When the caller rang, by their clock.
    pub invited_at_ms: i64,
}

/// The calls that rang here, until they end.
#[derive(Debug, Default)]
pub struct MissedCalls {
    ringing: HashSet<String>,
}

/// The incoming calls that ring here now, each as the call it is if nobody takes it.
pub fn ringing(list: &CallList) -> Vec<MissedCall> {
    let rings = |call: &&super::Call| {
        call.direction == CallDirection::Incoming && call.state == CallState::Ringing
    };
    list.calls
        .iter()
        .filter(rings)
        .map(|call| MissedCall {
            call_id: call.call_id.clone(),
            group_id_hex: call.group_id_hex.clone(),
            peer_account_id_hex: call.peer_account_id_hex.clone(),
            video: call.video,
            invited_at_ms: call.invited_at_ms,
        })
        .collect()
}

/// Whether an incoming call that ended for `why` without being taken was missed.
pub fn is_missed_reason(why: &str) -> bool {
    why == reason::TIMEOUT || why == reason::USER_HANGUP
}

impl MissedCalls {
    /// The calls missed since the list before. Each is told once.
    pub fn follow(&mut self, list: &CallList) -> Vec<MissedCall> {
        let mut missed = Vec::new();
        for call in &list.calls {
            if call.direction != CallDirection::Incoming {
                continue;
            }
            match &call.state {
                CallState::Ringing => {
                    self.ringing.insert(call.call_id.clone());
                }
                // A group call that rang out here goes on without this account (#1013): missed all the same.
                CallState::Ended { reason } | CallState::Joinable { reason } => {
                    if self.ringing.remove(&call.call_id) && is_missed_reason(reason) {
                        missed.push(MissedCall {
                            call_id: call.call_id.clone(),
                            group_id_hex: call.group_id_hex.clone(),
                            peer_account_id_hex: call.peer_account_id_hex.clone(),
                            video: call.video,
                            invited_at_ms: call.invited_at_ms,
                        });
                    }
                }
                // Taken: whatever ends it now, it was not missed.
                CallState::Connecting | CallState::Offering => {
                    self.ringing.remove(&call.call_id);
                }
            }
        }
        // A call that left the list unseen as ended (the account's calls stopped) is not told.
        self.ringing
            .retain(|id| list.calls.iter().any(|call| &call.call_id == id));
        missed
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Call, MediaState};

    fn call(id: &str, direction: CallDirection, state: CallState) -> Call {
        Call {
            call_id: id.into(),
            group_id_hex: "g1".into(),
            peer_account_id_hex: "alice".into(),
            direction,
            video: true,
            state,
            invited_at_ms: 1_000,
            group: false,
            participants: Vec::new(),
            media: MediaState::Waiting,
        }
    }

    #[test]
    fn a_group_call_that_rang_out_here_is_missed_once_and_one_declined_is_not() {
        let joinable = |why: &str| CallState::Joinable { reason: why.into() };
        let mut missed = MissedCalls::default();
        missed.follow(&list(vec![call(
            "c1",
            CallDirection::Incoming,
            CallState::Ringing,
        )]));
        let rang_out = list(vec![call(
            "c1",
            CallDirection::Incoming,
            joinable(reason::TIMEOUT),
        )]);
        assert_eq!(missed.follow(&rang_out).len(), 1);
        // It ends later, when the last of the others leaves: not told again.
        let over = list(vec![call(
            "c1",
            CallDirection::Incoming,
            ended(reason::USER_HANGUP),
        )]);
        assert!(missed.follow(&over).is_empty());

        let mut missed = MissedCalls::default();
        missed.follow(&list(vec![call(
            "c2",
            CallDirection::Incoming,
            CallState::Ringing,
        )]));
        let declined = list(vec![call(
            "c2",
            CallDirection::Incoming,
            joinable(reason::DECLINED),
        )]);
        assert!(missed.follow(&declined).is_empty());
    }

    #[test]
    fn a_call_rings_here_while_it_is_incoming_and_nobody_took_it() {
        let calls = list(vec![
            call("c1", CallDirection::Incoming, CallState::Ringing),
            call("c2", CallDirection::Outgoing, CallState::Offering),
            call("c3", CallDirection::Incoming, CallState::Connecting),
            call("c4", CallDirection::Incoming, ended(reason::TIMEOUT)),
        ]);
        let rings = ringing(&calls);
        assert_eq!(rings.len(), 1);
        assert_eq!(rings[0].call_id, "c1");
        assert!(rings[0].video);
    }

    fn list(calls: Vec<Call>) -> CallList {
        CallList {
            calls,
            ..CallList::default()
        }
    }

    fn ended(why: &str) -> CallState {
        CallState::Ended { reason: why.into() }
    }

    #[test]
    fn an_incoming_call_that_rang_out_or_that_the_caller_stopped_is_missed_once() {
        for why in [reason::TIMEOUT, reason::USER_HANGUP] {
            let mut missed = MissedCalls::default();
            let ringing = call("c1", CallDirection::Incoming, CallState::Ringing);
            assert!(missed.follow(&list(vec![ringing])).is_empty());
            let over = list(vec![call("c1", CallDirection::Incoming, ended(why))]);
            let told = missed.follow(&over);
            assert_eq!(
                told,
                vec![MissedCall {
                    call_id: "c1".into(),
                    group_id_hex: "g1".into(),
                    peer_account_id_hex: "alice".into(),
                    video: true,
                    invited_at_ms: 1_000,
                }],
                "{why}"
            );
            assert!(missed.follow(&over).is_empty(), "once");
        }
    }

    #[test]
    fn a_declined_taken_failed_or_busy_call_is_not_missed() {
        for why in [
            reason::DECLINED,
            reason::DECLINED_ELSEWHERE,
            reason::ANSWERED_ELSEWHERE,
            reason::BUSY,
            reason::GLARE,
            reason::PUBLISH_FAILED,
            "media_failed",
        ] {
            let mut missed = MissedCalls::default();
            missed.follow(&list(vec![call(
                "c1",
                CallDirection::Incoming,
                CallState::Ringing,
            )]));
            let over = list(vec![call("c1", CallDirection::Incoming, ended(why))]);
            assert!(missed.follow(&over).is_empty(), "{why}");
        }
    }

    #[test]
    fn a_call_taken_and_then_hung_up_by_the_caller_is_not_missed() {
        let mut missed = MissedCalls::default();
        missed.follow(&list(vec![call(
            "c1",
            CallDirection::Incoming,
            CallState::Ringing,
        )]));
        missed.follow(&list(vec![call(
            "c1",
            CallDirection::Incoming,
            CallState::Connecting,
        )]));
        let over = list(vec![call(
            "c1",
            CallDirection::Incoming,
            ended(reason::USER_HANGUP),
        )]);
        assert!(missed.follow(&over).is_empty());
    }

    #[test]
    fn a_call_that_never_rang_here_or_an_outgoing_one_is_not_missed() {
        let mut missed = MissedCalls::default();
        let late = list(vec![call(
            "old",
            CallDirection::Incoming,
            ended(reason::TIMEOUT),
        )]);
        assert!(missed.follow(&late).is_empty(), "heard only once over");
        missed.follow(&list(vec![call(
            "out",
            CallDirection::Outgoing,
            CallState::Offering,
        )]));
        let over = list(vec![call(
            "out",
            CallDirection::Outgoing,
            ended(reason::TIMEOUT),
        )]);
        assert!(missed.follow(&over).is_empty(), "the other side missed it");
    }

    #[test]
    fn a_ringing_call_that_leaves_the_list_is_forgotten() {
        let mut missed = MissedCalls::default();
        missed.follow(&list(vec![call(
            "c1",
            CallDirection::Incoming,
            CallState::Ringing,
        )]));
        assert!(missed.follow(&list(vec![])).is_empty());
        let over = list(vec![call(
            "c1",
            CallDirection::Incoming,
            ended(reason::TIMEOUT),
        )]);
        assert!(missed.follow(&over).is_empty());
    }
}
