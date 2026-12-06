// SPDX-License-Identifier: AGPL-3.0-only
// Translated from Pika (MIT) at dd226e2: rust/src/core/call_control.rs (call states, end reasons, the offer timeout,
// start/accept/reject/end and inbound signals) and crates/pika-marmot-runtime/src/call_runtime.rs (the inbound policy).
// White Noise has no calls. Glare, "answered on another device" and the media signals are this app's: docs/calls.md.
//! One account's calls as a state machine, without I/O or clocks of its own: every input names the time, and every
//! output is a signal to send or the calls as they now are. `calls/mod.rs` feeds it MDK's messages and the commands.

use serde::Serialize;
use specta::Type;

use super::signal::{Body, Candidate, Signal};

/// How long a call rings before it ends unanswered, on both sides, measured from the invite's `ts_ms`: Pika's offer
/// timeout (rust/src/core/mod.rs, `CallOfferTimeout` after 30 s).
pub const RING_TIMEOUT_MS: i64 = 30_000;
/// How far a signal's `ts_ms` may be from this device's clock. An older signal belongs to a call that has rung out or
/// ended, so it is dropped, not acted on; one from further ahead comes from a wrong clock.
pub const MAX_AGE_MS: i64 = 60_000;
/// How long an ended call stays in the list, so that a screen can say why it ended, and late signals of it are known.
pub const ENDED_KEPT_MS: i64 = 60_000;
/// `call.candidates` messages each side may send after its offer or answer.
pub const MOST_CANDIDATE_MESSAGES: u8 = 1;

/// Pika's `CallEndReason`s that this app sends, as they travel, and its own.
pub mod reason {
    pub const USER_HANGUP: &str = "user_hangup";
    pub const TIMEOUT: &str = "timeout";
    pub const DECLINED: &str = "declined";
    pub const PUBLISH_FAILED: &str = "publish_failed";
    /// The callee is in another call. Pika has no word of its own for it.
    pub const BUSY: &str = "busy";
    /// Not sent: the callee's other device took the call.
    pub const ANSWERED_ELSEWHERE: &str = "answered_elsewhere";
    /// Not sent: the callee's other device declined it.
    pub const DECLINED_ELSEWHERE: &str = "declined_elsewhere";
    /// Not sent: both called each other at once, and this call gave way to the other one.
    pub const GLARE: &str = "glare";
    /// Pika's refusal of an invite in a group: calls are between two people.
    pub const UNSUPPORTED_GROUP: &str = "unsupported_group";
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum CallDirection {
    Outgoing,
    Incoming,
}

/// Pika's `CallStatus`, without `Active`: that is the media engine's to say (#995).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum CallState {
    /// Outgoing: the invite went out, and the callee has not answered.
    Offering,
    /// Incoming: it rings here.
    Ringing,
    /// Accepted: offer, answer and candidates go between the two.
    Connecting,
    /// Over. `reason` as `call.end` and `call.reject` carry it, or one of the reasons this device notes.
    Ended { reason: String },
}

impl CallState {
    pub(crate) fn live(&self) -> bool {
        !matches!(self, CallState::Ended { .. })
    }
}

/// What the other side sent for the media, once there is something.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteMedia {
    /// The other side's offer (on the callee) or answer (on the caller).
    pub sdp: Option<String>,
    /// Every candidate the other side sent, with its SDP or after.
    pub candidates: Vec<Candidate>,
}

/// How far the media engine got with a call that was taken (docs/calls.md, "Media"). Pika's `Active` is `connected`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum MediaState {
    /// Not taken yet, or offer, answer and candidates are on their way.
    #[default]
    Waiting,
    /// The connection is up, and the certificate on it is the one the other side's signal announced.
    Connected,
    /// It could not be made, the certificate was another, or a connection that was up was lost.
    Failed,
}

/// One call, as the front end sees it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Call {
    pub call_id: String,
    pub group_id_hex: String,
    /// The other person.
    pub peer_account_id_hex: String,
    pub direction: CallDirection,
    pub video: bool,
    pub state: CallState,
    /// When the invite was sent, in milliseconds since the Unix epoch, by the caller's clock.
    #[specta(type = u32)] // a number in TypeScript, as `EpochMs`
    pub invited_at_ms: i64,
    pub remote: RemoteMedia,
    pub media: MediaState,
}

/// A signal to send to a chat.
#[derive(Clone, Debug, PartialEq)]
pub struct Outgoing {
    pub group_id_hex: String,
    pub signal: Signal,
}

/// Why a command was refused. Nothing changed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum CallProblem {
    /// The account is in another call already.
    Busy,
    /// No call with that id, or it has ended.
    NotFound,
    /// The call is not in a state for that: accepting a call that is not ringing here, an answer from the caller, a
    /// second `call.candidates`, and the like.
    WrongState,
    /// Calls are between two people for now; groups come with the mesh (#1013).
    NotOneToOne,
    /// The user refused the microphone when the call was placed or taken (Android's dialog, #1050). A call that rings
    /// here keeps ringing.
    NoMicrophone,
    /// A picture of the camera that is not a JPEG, or larger than 1280×720 (`video::I420::from_jpeg`).
    BadPicture,
    /// The system does not let the app record the screen: on macOS it is not allowed under Privacy & Security, Screen &
    /// System Audio Recording (#1068).
    NoScreenAccess,
    /// The screen cannot be shared: not on this device, or the screen or window is gone (#1068).
    ScreenUnavailable,
}

/// What the machine holds per call, beside what is shown.
#[derive(Clone, Debug)]
struct Entry {
    call: Call,
    /// When it rings out, by this device's clock.
    ring_deadline_ms: i64,
    /// When it ended, by this device's clock.
    ended_at_ms: Option<i64>,
    /// Whether this side sent its offer or answer.
    sent_description: bool,
    candidate_messages_sent: u8,
}

/// One account's calls. At most one is live at a time; ended ones stay for `ENDED_KEPT_MS`.
pub struct Machine {
    me: String,
    entries: Vec<Entry>,
}

/// What an input did: signals to send, and whether the list changed.
#[derive(Debug, Default, PartialEq)]
pub struct Effects {
    pub send: Vec<Outgoing>,
    pub changed: bool,
}

impl Effects {
    /// The list changed, and nothing is to be sent.
    pub fn changed_only() -> Self {
        Self {
            send: Vec::new(),
            changed: true,
        }
    }

    fn send(group_id_hex: &str, signal: Signal, changed: bool) -> Self {
        Self {
            send: vec![Outgoing {
                group_id_hex: group_id_hex.to_owned(),
                signal,
            }],
            changed,
        }
    }
}

fn same(a: &str, b: &str) -> bool {
    a.eq_ignore_ascii_case(b)
}

impl Machine {
    /// The account's id in hex: signals it sent from another device are told apart by it.
    pub fn new(me: &str) -> Self {
        Self {
            me: me.to_ascii_lowercase(),
            entries: Vec::new(),
        }
    }

    /// The account's id, in lowercase hex.
    pub fn me(&self) -> &str {
        &self.me
    }

    /// The calls, live and recently ended, oldest first.
    pub fn calls(&self) -> Vec<Call> {
        self.entries
            .iter()
            .map(|entry| entry.call.clone())
            .collect()
    }

    /// The accept of a call could not be sent: it rings here again, as Pika's stays ringing. True when it did.
    pub fn accept_failed(&mut self, call_id: &str) -> bool {
        match self.find(call_id) {
            Some(entry)
                if entry.call.state == CallState::Connecting
                    && entry.call.direction == CallDirection::Incoming
                    && !entry.sent_description =>
            {
                entry.call.state = CallState::Ringing;
                true
            }
            _ => false,
        }
    }

    /// What the media engine says of a call that was taken. True when that changed the list: a call that is over, or not
    /// taken, keeps what it had.
    pub fn set_media(&mut self, call_id: &str, media: MediaState) -> bool {
        match self.find(call_id) {
            Some(entry)
                if entry.call.state == CallState::Connecting && entry.call.media != media =>
            {
                entry.call.media = media;
                true
            }
            _ => false,
        }
    }

    /// Whether `call_id` is a live call of this account.
    pub fn is_live(&self, call_id: &str) -> bool {
        self.entries
            .iter()
            .any(|entry| entry.call.call_id == call_id && entry.call.state.live())
    }

    fn live(&self) -> Option<&Entry> {
        self.entries.iter().find(|entry| entry.call.state.live())
    }

    fn find(&mut self, call_id: &str) -> Option<&mut Entry> {
        self.entries
            .iter_mut()
            .find(|entry| entry.call.call_id == call_id)
    }

    fn live_call(&mut self, call_id: &str) -> Result<&mut Entry, CallProblem> {
        self.find(call_id)
            .filter(|entry| entry.call.state.live())
            .ok_or(CallProblem::NotFound)
    }

    fn end(entry: &mut Entry, reason: &str, now_ms: i64) {
        entry.call.state = CallState::Ended {
            reason: reason.to_owned(),
        };
        entry.ended_at_ms = Some(now_ms);
    }

    /// Rings `peer` in `group_id_hex`, as Pika's `start_call_internal`: refused while another call is live.
    pub fn start(
        &mut self,
        call_id: String,
        group_id_hex: &str,
        peer: &str,
        video: bool,
        now_ms: i64,
    ) -> Result<(Call, Effects), CallProblem> {
        if self.live().is_some() {
            return Err(CallProblem::Busy);
        }
        let call = Call {
            call_id: call_id.clone(),
            group_id_hex: group_id_hex.to_ascii_lowercase(),
            peer_account_id_hex: peer.to_ascii_lowercase(),
            direction: CallDirection::Outgoing,
            video,
            state: CallState::Offering,
            invited_at_ms: now_ms,
            remote: RemoteMedia::default(),
            media: MediaState::Waiting,
        };
        self.entries.push(Entry {
            call: call.clone(),
            ring_deadline_ms: now_ms + RING_TIMEOUT_MS,
            ended_at_ms: None,
            sent_description: false,
            candidate_messages_sent: 0,
        });
        let invite = Signal {
            call_id,
            ts_ms: now_ms,
            body: Body::Invite { video },
        };
        Ok((
            call.clone(),
            Effects::send(&call.group_id_hex, invite, true),
        ))
    }

    /// Takes a call that rings here.
    pub fn accept(&mut self, call_id: &str, now_ms: i64) -> Result<Effects, CallProblem> {
        let entry = self.live_call(call_id)?;
        if entry.call.state != CallState::Ringing {
            return Err(CallProblem::WrongState);
        }
        entry.call.state = CallState::Connecting;
        let accept = Signal {
            call_id: call_id.to_owned(),
            ts_ms: now_ms,
            body: Body::Accept,
        };
        Ok(Effects::send(&entry.call.group_id_hex, accept, true))
    }

    /// Declines a call that rings here: it ends here at once, and the caller is told.
    pub fn decline(&mut self, call_id: &str, now_ms: i64) -> Result<Effects, CallProblem> {
        let entry = self.live_call(call_id)?;
        if entry.call.state != CallState::Ringing {
            return Err(CallProblem::WrongState);
        }
        Self::end(entry, reason::DECLINED, now_ms);
        let reject = Signal {
            call_id: call_id.to_owned(),
            ts_ms: now_ms,
            body: Body::Reject {
                reason: reason::DECLINED.to_owned(),
            },
        };
        Ok(Effects::send(&entry.call.group_id_hex, reject, true))
    }

    /// Hangs up a live call, in any state: it ends here at once, and the other side is told.
    pub fn hang_up(&mut self, call_id: &str, now_ms: i64) -> Result<Effects, CallProblem> {
        self.end_with(call_id, reason::USER_HANGUP, now_ms)
    }

    /// Ends a live call for `why`, and tells the other side.
    pub fn end_with(
        &mut self,
        call_id: &str,
        why: &str,
        now_ms: i64,
    ) -> Result<Effects, CallProblem> {
        let entry = self.live_call(call_id)?;
        Self::end(entry, why, now_ms);
        let end = Signal {
            call_id: call_id.to_owned(),
            ts_ms: now_ms,
            body: Body::End {
                reason: why.to_owned(),
            },
        };
        Ok(Effects::send(&entry.call.group_id_hex, end, true))
    }

    /// Ends a call whose invite could not be sent, without telling anyone.
    pub fn failed(&mut self, call_id: &str, now_ms: i64) -> bool {
        match self.live_call(call_id) {
            Ok(entry) => {
                Self::end(entry, reason::PUBLISH_FAILED, now_ms);
                true
            }
            Err(_) => false,
        }
    }

    /// Sends this side's offer, answer or late candidates. The caller offers and the callee answers, each once, in a
    /// call that was accepted; then at most `MOST_CANDIDATE_MESSAGES` more with candidates found late.
    pub fn media(
        &mut self,
        call_id: &str,
        body: Body,
        now_ms: i64,
    ) -> Result<Effects, CallProblem> {
        let entry = self.live_call(call_id)?;
        if entry.call.state != CallState::Connecting {
            return Err(CallProblem::WrongState);
        }
        let outgoing = entry.call.direction == CallDirection::Outgoing;
        match &body {
            Body::Offer { .. } if outgoing && !entry.sent_description => {
                entry.sent_description = true
            }
            Body::Answer { .. } if !outgoing && !entry.sent_description => {
                entry.sent_description = true
            }
            Body::Candidates { .. }
                if entry.sent_description
                    && entry.candidate_messages_sent < MOST_CANDIDATE_MESSAGES =>
            {
                entry.candidate_messages_sent += 1
            }
            _ => return Err(CallProblem::WrongState),
        }
        let signal = Signal {
            call_id: call_id.to_owned(),
            ts_ms: now_ms,
            body,
        };
        Ok(Effects::send(&entry.call.group_id_hex, signal, false))
    }

    /// A call signal arrived in `group_id_hex` from `sender`, an account id in hex. Stale signals, signals of calls
    /// this device does not know, and signals out of turn change nothing.
    pub fn received(
        &mut self,
        group_id_hex: &str,
        sender: &str,
        signal: Signal,
        now_ms: i64,
    ) -> Effects {
        if (now_ms - signal.ts_ms).abs() > MAX_AGE_MS {
            return Effects::default();
        }
        if same(sender, &self.me) {
            return self.sent_by_own_device(group_id_hex, signal, now_ms);
        }
        if let Body::Invite { video } = signal.body {
            return self.invited(
                group_id_hex,
                sender,
                signal.call_id,
                signal.ts_ms,
                video,
                now_ms,
            );
        }
        let Some(entry) = self.find(&signal.call_id) else {
            return Effects::default();
        };
        // Only the other person of the call, in its chat, speaks for it.
        if !same(&entry.call.group_id_hex, group_id_hex)
            || !same(&entry.call.peer_account_id_hex, sender)
            || !entry.call.state.live()
        {
            return Effects::default();
        }
        let outgoing = entry.call.direction == CallDirection::Outgoing;
        match (&entry.call.state, signal.body) {
            (CallState::Offering, Body::Accept) => {
                entry.call.state = CallState::Connecting;
                Effects::changed_only()
            }
            (CallState::Offering, Body::Reject { reason }) => {
                Self::end(entry, &reason, now_ms);
                Effects::changed_only()
            }
            (_, Body::End { reason }) => {
                Self::end(entry, &reason, now_ms);
                Effects::changed_only()
            }
            (CallState::Connecting, Body::Offer { sdp, candidates })
                if !outgoing && entry.call.remote.sdp.is_none() =>
            {
                entry.call.remote.sdp = Some(sdp);
                entry.call.remote.candidates.extend(candidates);
                Effects::changed_only()
            }
            (CallState::Connecting, Body::Answer { sdp, candidates })
                if outgoing && entry.call.remote.sdp.is_none() =>
            {
                entry.call.remote.sdp = Some(sdp);
                entry.call.remote.candidates.extend(candidates);
                Effects::changed_only()
            }
            (CallState::Connecting, Body::Candidates { candidates })
                if entry.call.remote.sdp.is_some() =>
            {
                entry.call.remote.candidates.extend(candidates);
                Effects::changed_only()
            }
            _ => Effects::default(),
        }
    }

    fn invited(
        &mut self,
        group_id_hex: &str,
        sender: &str,
        call_id: String,
        ts_ms: i64,
        video: bool,
        now_ms: i64,
    ) -> Effects {
        // The same invite again, or one of a call that ended here.
        if self.find(&call_id).is_some() {
            return Effects::default();
        }
        let ring_deadline_ms = ts_ms.min(now_ms) + RING_TIMEOUT_MS;
        if ring_deadline_ms <= now_ms {
            return Effects::default();
        }
        let mut accept_at_once = false;
        if let Some(live) = self.live() {
            let glare = live.call.direction == CallDirection::Outgoing
                && live.call.state == CallState::Offering
                && same(&live.call.group_id_hex, group_id_hex)
                && same(&live.call.peer_account_id_hex, sender);
            if !glare {
                // Busy: the caller hears so, and nothing rings here.
                let reject = Signal {
                    call_id,
                    ts_ms: now_ms,
                    body: Body::Reject {
                        reason: reason::BUSY.to_owned(),
                    },
                };
                return Effects::send(group_id_hex, reject, false);
            }
            // Both called each other at once. Both sides keep the call whose id sorts first: the other side gives up
            // its own call when this side's invite arrives there, and takes this one.
            if live.call.call_id < call_id {
                return Effects::default();
            }
            let own = live.call.call_id.clone();
            if let Some(entry) = self.find(&own) {
                Self::end(entry, reason::GLARE, now_ms);
            }
            accept_at_once = true;
        }
        let state = if accept_at_once {
            CallState::Connecting
        } else {
            CallState::Ringing
        };
        let call = Call {
            call_id: call_id.clone(),
            group_id_hex: group_id_hex.to_ascii_lowercase(),
            peer_account_id_hex: sender.to_ascii_lowercase(),
            direction: CallDirection::Incoming,
            video,
            state,
            invited_at_ms: ts_ms,
            remote: RemoteMedia::default(),
            media: MediaState::Waiting,
        };
        self.entries.push(Entry {
            call,
            ring_deadline_ms,
            ended_at_ms: None,
            sent_description: false,
            candidate_messages_sent: 0,
        });
        if accept_at_once {
            let accept = Signal {
                call_id,
                ts_ms: now_ms,
                body: Body::Accept,
            };
            return Effects::send(group_id_hex, accept, true);
        }
        Effects::changed_only()
    }

    /// A signal the account sent from another of its devices, or this device's own coming back. Only one matters: the
    /// other device answered a call that rings here too.
    fn sent_by_own_device(&mut self, group_id_hex: &str, signal: Signal, now_ms: i64) -> Effects {
        let Some(entry) = self.find(&signal.call_id) else {
            return Effects::default();
        };
        if entry.call.state != CallState::Ringing || !same(&entry.call.group_id_hex, group_id_hex) {
            return Effects::default();
        }
        let why = match signal.body {
            Body::Accept => reason::ANSWERED_ELSEWHERE,
            Body::Reject { .. } => reason::DECLINED_ELSEWHERE,
            _ => return Effects::default(),
        };
        Self::end(entry, why, now_ms);
        Effects::changed_only()
    }

    /// The time passed: calls that rang out end, as Pika's `handle_call_offer_timeout`, and the other side is told;
    /// ended calls older than `ENDED_KEPT_MS` leave the list.
    pub fn tick(&mut self, now_ms: i64) -> Effects {
        let mut effects = Effects::default();
        for entry in &mut self.entries {
            let rings = matches!(entry.call.state, CallState::Offering | CallState::Ringing);
            if rings && now_ms >= entry.ring_deadline_ms {
                Self::end(entry, reason::TIMEOUT, now_ms);
                effects.changed = true;
                effects.send.push(Outgoing {
                    group_id_hex: entry.call.group_id_hex.clone(),
                    signal: Signal {
                        call_id: entry.call.call_id.clone(),
                        ts_ms: now_ms,
                        body: Body::End {
                            reason: reason::TIMEOUT.to_owned(),
                        },
                    },
                });
            }
        }
        let before = self.entries.len();
        self.entries.retain(|entry| {
            entry
                .ended_at_ms
                .is_none_or(|at| now_ms - at < ENDED_KEPT_MS)
        });
        effects.changed |= self.entries.len() != before;
        effects
    }

    /// Whether `tick` has anything to do now or later.
    pub fn idle(&self) -> bool {
        self.entries.is_empty()
    }
}

#[cfg(test)]
#[path = "machine_tests.rs"]
mod tests;
