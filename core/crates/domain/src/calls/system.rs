// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls. The call states and end reasons are Pika's (rust/src/core/call_control.rs at dd226e2, MIT);
// what the system is told follows Apple's CallKit (CXProvider reports, CXCallEndedReason) and Android's self-managed
// ConnectionService (Connection states, DisconnectCause). See plugins/call/README.md.
//! The phone's own call screen, as the account's calls change: what the system is to be told (`follow`), and what the
//! user's actions on the system's screen mean for the calls (`heard`). No I/O: `phone.rs` feeds it the call list and
//! passes on what it answers.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use specta::Type;

pub use crate::ports::call_screen::{AudioRoute, EndReason, Report, SystemEvent};

use super::machine::reason;
use super::{Call, CallDirection, CallList, CallState, MediaState};

/// How far the system was told about a call. In this order.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Told {
    /// It rings on the system's incoming call screen.
    Ringing,
    /// It is in the system's call list as an outgoing call that rings at the other end.
    Placed,
    /// Taken: the media is on its way.
    Taken,
    /// The media is up.
    Connected,
}

#[derive(Clone, Debug)]
struct Entry {
    told: Told,
    /// The microphone, as the system has it.
    muted: bool,
    /// Where the sound goes, as the system last said.
    route: AudioRoute,
    /// Whether this side asked the account's calls to end it because its media failed.
    ending: bool,
}

/// What the user did on the system's screen means for the account's calls.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Action {
    Accept(String),
    Decline(String),
    End(String),
    Mute(String, bool),
}

/// A call's sound as the system has it, for the page's Speaker and Mute (the `callAudioChanged` event).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CallAudio {
    pub call_id: String,
    pub route: AudioRoute,
    pub muted: bool,
}

/// Where a call's sound goes, or its microphone, changed on the phone's own call screen or by a headset
/// (plugins/call/README.md). Phones only.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CallAudioChanged {
    pub audio: CallAudio,
}

/// What a change of the call list, or a word from the system, comes to.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Outcome {
    /// For the system, in this order.
    pub reports: Vec<Report>,
    /// For the account's calls.
    pub actions: Vec<Action>,
    /// For the page: the sound of a call changed.
    pub audio: Option<CallAudio>,
}

/// The system's view of one account's calls.
#[derive(Debug, Default)]
pub struct SystemCalls {
    told: HashMap<String, Entry>,
    /// The account turned "Notify me about calls" off (design audit P3): a call that rings here is not given to the
    /// system, and only the app rings it.
    quiet: bool,
}

/// The system's words for a reason of the wire or of this device (docs/calls.md, "States").
pub fn end_reason(why: &str) -> EndReason {
    match why {
        reason::USER_HANGUP | reason::DECLINED | reason::BUSY | reason::GLARE => {
            EndReason::RemoteEnded
        }
        reason::TIMEOUT => EndReason::Unanswered,
        reason::ANSWERED_ELSEWHERE => EndReason::AnsweredElsewhere,
        reason::DECLINED_ELSEWHERE => EndReason::DeclinedElsewhere,
        // publish_failed, unsupported_group, a failed connection, and reasons this app does not know.
        _ => EndReason::Failed,
    }
}

impl SystemCalls {
    /// Whether calls that start ringing from now on stay out of the system's call screen. One it rings already keeps
    /// ringing there. A call taken in the app goes in as a call placed here, so that its sound has the system's session.
    pub fn set_quiet(&mut self, quiet: bool) {
        self.quiet = quiet;
    }

    /// What the system is to be told now that the calls are `list`, and the microphone is off for `muted`. Incoming and
    /// outgoing reports name the other person by `peer_account_id_hex`: the caller puts the name in (`named`).
    pub fn follow(&mut self, list: &CallList, muted: Option<&str>) -> Outcome {
        let mut out = Outcome::default();
        for call in &list.calls {
            self.follow_call(call, &mut out);
        }
        // Calls the system holds that left the list: the account's calls stopped. They end on the system's screen too.
        let gone: Vec<String> = self
            .told
            .keys()
            .filter(|id| !list.calls.iter().any(|call| &call.call_id == *id))
            .cloned()
            .collect();
        for call_id in gone {
            self.told.remove(&call_id);
            out.reports.push(Report::Ended {
                call_id,
                reason: EndReason::Failed,
            });
        }
        // The microphone: the system's Mute shows what the app has.
        for (call_id, entry) in &mut self.told {
            let wanted = muted == Some(call_id.as_str());
            if entry.muted != wanted {
                entry.muted = wanted;
                out.reports.push(Report::Muted {
                    call_id: call_id.clone(),
                    muted: wanted,
                });
            }
        }
        out
    }

    fn follow_call(&mut self, call: &Call, out: &mut Outcome) {
        let id = call.call_id.clone();
        let told = self.told.get(&id).map(|entry| entry.told);
        let mut tell = |told: Told, report: Report, out: &mut Outcome| {
            let entry = self.told.entry(id.clone()).or_insert(Entry {
                told,
                muted: false,
                route: AudioRoute::default(),
                ending: false,
            });
            entry.told = told;
            out.reports.push(report);
        };
        match &call.state {
            CallState::Ringing if told.is_none() && !self.quiet => tell(
                Told::Ringing,
                Report::Incoming {
                    call_id: id.clone(),
                    caller: call.peer_account_id_hex.clone(),
                    video: call.video,
                },
                out,
            ),
            CallState::Offering if told.is_none() => tell(
                Told::Placed,
                Report::Outgoing {
                    call_id: id.clone(),
                    callee: call.peer_account_id_hex.clone(),
                    video: call.video,
                },
                out,
            ),
            CallState::Connecting => {
                match told {
                    // Taken before the system heard of it: the call that won a glare, or one taken as the app started.
                    // It must not ring now, so it goes in as a call placed here.
                    None => {
                        tell(
                            Told::Placed,
                            Report::Outgoing {
                                call_id: id.clone(),
                                callee: call.peer_account_id_hex.clone(),
                                video: call.video,
                            },
                            out,
                        );
                        tell(
                            Told::Taken,
                            Report::Connecting {
                                call_id: id.clone(),
                            },
                            out,
                        );
                    }
                    Some(Told::Ringing) => tell(
                        Told::Taken,
                        Report::Answered {
                            call_id: id.clone(),
                        },
                        out,
                    ),
                    Some(Told::Placed) => tell(
                        Told::Taken,
                        Report::Connecting {
                            call_id: id.clone(),
                        },
                        out,
                    ),
                    Some(Told::Taken | Told::Connected) => {}
                }
                if call.media == MediaState::Connected
                    && self
                        .told
                        .get(&id)
                        .is_some_and(|entry| entry.told < Told::Connected)
                {
                    let mut tell = |told: Told, report: Report, out: &mut Outcome| {
                        if let Some(entry) = self.told.get_mut(&id) {
                            entry.told = told;
                        }
                        out.reports.push(report);
                    };
                    tell(
                        Told::Connected,
                        Report::Connected {
                            call_id: id.clone(),
                        },
                        out,
                    );
                }
                // A connection that could not be made, or was lost: the call ends, so that the other side hears it,
                // also while the page is away. The page does the same when it runs (useCall.ts); the second is refused.
                if call.media == MediaState::Failed
                    && let Some(entry) = self.told.get_mut(&id)
                    && !entry.ending
                {
                    entry.ending = true;
                    out.actions.push(Action::End(id.clone()));
                }
            }
            // Only a call the system holds: one that ended before it heard of it is not reported. A group call that goes on
            // without this account (it rang out, was declined, or this account left; #1013) ends on the system's screen
            // too: joining it again is the app's banner.
            CallState::Ended { reason } | CallState::Joinable { reason } if told.is_some() => {
                self.told.remove(&id);
                out.reports.push(Report::Ended {
                    call_id: id.clone(),
                    reason: end_reason(reason),
                });
            }
            _ => {}
        }
    }

    /// What the user's action on the system's screen means, with the calls as they are in `list`.
    pub fn heard(&mut self, event: SystemEvent, list: &CallList) -> Outcome {
        let mut out = Outcome::default();
        let state_of = |call_id: &str| {
            list.calls
                .iter()
                .find(|call| call.call_id == call_id)
                .map(|call| (&call.state, call.direction))
        };
        match event {
            SystemEvent::Answer { call_id } => {
                if let Some((CallState::Ringing, _)) = state_of(&call_id) {
                    out.actions.push(Action::Accept(call_id));
                }
            }
            SystemEvent::End { call_id } => match state_of(&call_id) {
                Some((CallState::Ringing, CallDirection::Incoming)) => {
                    out.actions.push(Action::Decline(call_id))
                }
                Some((CallState::Ended { .. } | CallState::Joinable { .. }, _)) | None => {}
                Some(_) => out.actions.push(Action::End(call_id)),
            },
            SystemEvent::Muted { call_id, muted } => {
                let live = state_of(&call_id).is_some_and(|(state, _)| state.live());
                if let Some(entry) = self.told.get_mut(&call_id)
                    && live
                {
                    entry.muted = muted;
                    out.actions.push(Action::Mute(call_id.clone(), muted));
                    out.audio = Some(CallAudio {
                        call_id,
                        route: entry.route,
                        muted,
                    });
                }
            }
            SystemEvent::Route { call_id, route } => {
                if let Some(entry) = self.told.get_mut(&call_id) {
                    entry.route = route;
                    out.audio = Some(CallAudio {
                        call_id,
                        route,
                        muted: entry.muted,
                    });
                }
            }
        }
        out
    }

    /// Whether the system holds the call: a report about it reaches the system.
    pub fn holds(&self, call_id: &str) -> bool {
        self.told.contains_key(call_id)
    }

    /// The account's calls stop (the scope ended): every call the system holds ends there too.
    pub fn close(&mut self) -> Vec<Report> {
        self.told
            .drain()
            .map(|(call_id, _)| Report::Ended {
                call_id,
                reason: EndReason::Failed,
            })
            .collect()
    }
}

/// The calls the system took, over every account: from an `Incoming` or `Outgoing` report it accepted until the call's
/// `Ended`. While there is one the call rings on the system's screen or goes on, and on iOS the runtime stays open in the
/// background (the app's `plugins/lifecycle/scene.rs`). A call the system refused (Do Not Disturb, a blocked caller) is not one:
/// no audio session keeps the app running then.
#[derive(Debug, Default)]
pub struct Taken {
    calls: std::collections::HashSet<String>,
}

impl Taken {
    /// After the system answered `report`: `accepted` when it took it. Whether the system holds a call now.
    pub fn after(&mut self, report: &Report, accepted: bool) -> bool {
        match report {
            Report::Incoming { call_id, .. } | Report::Outgoing { call_id, .. } if accepted => {
                self.calls.insert(call_id.clone());
            }
            Report::Ended { call_id, .. } => {
                self.calls.remove(call_id);
            }
            _ => {}
        }
        self.any()
    }

    pub fn any(&self) -> bool {
        !self.calls.is_empty()
    }
}

/// The report with the other person's name in place of their account id.
pub fn named(report: Report, name: impl FnOnce(&str) -> String) -> Report {
    match report {
        Report::Incoming {
            call_id,
            caller,
            video,
        } => Report::Incoming {
            call_id,
            caller: name(&caller),
            video,
        },
        Report::Outgoing {
            call_id,
            callee,
            video,
        } => Report::Outgoing {
            call_id,
            callee: name(&callee),
            video,
        },
        other => other,
    }
}

#[cfg(test)]
#[path = "system_tests.rs"]
mod tests;
