// SPDX-License-Identifier: AGPL-3.0-only
// Translated from Pika (MIT) at dd226e2: rust/src/core/call_control.rs (call states, end reasons, the offer timeout,
// start/accept/reject/end and inbound signals) and crates/pika-marmot-runtime/src/call_runtime.rs (the inbound policy).
// White Noise has no calls. Glare, "answered on another device", the media signals and the mesh of up to four (#1013)
// are this app's: docs/calls.md.
//! One account's calls as a state machine, without I/O or clocks of its own: every input names the time, and every
//! output is a signal to send or the calls as they now are. The app's `calls/mod.rs` feeds it MDK's messages and the
//! commands.
//!
//! A call is between the members of one chat: two people, or a group, where up to `MAX_IN_CALL` take part as a mesh.
//! Every pair of those in the call has its own connection, set up as a call of two: of each pair, the one who joined
//! first offers and the other answers, so both sides agree who offers without another message.

use std::collections::HashMap;

use serde::Serialize;
use specta::Type;

use super::signal::{Body, Candidate, InCall, Signal};

/// How long a call rings before it ends unanswered, on both sides, measured from the invite's `ts_ms`: Pika's offer
/// timeout (rust/src/core/mod.rs, `CallOfferTimeout` after 30 s).
pub const RING_TIMEOUT_MS: i64 = 30_000;
/// How far a signal's `ts_ms` may be from this device's clock. An older signal belongs to a call that has rung out or
/// ended, so it is dropped, not acted on; one from further ahead comes from a wrong clock.
pub const MAX_AGE_MS: i64 = 60_000;
/// How long an ended call stays in the list, so that a screen can say why it ended, and late signals of it are known.
pub const ENDED_KEPT_MS: i64 = 60_000;
/// `call.candidates` messages each side of a pair may send after its offer or answer.
pub const MOST_CANDIDATE_MESSAGES: u8 = 1;
/// How many people can be in one call: a mesh, each with a connection to every other (#1013). Larger groups come later
/// with a forwarding server.
pub const MAX_IN_CALL: usize = 4;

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
    /// Pika's refusal of an invite in a group. This app no longer sends it (#1013), and still understands it.
    pub const UNSUPPORTED_GROUP: &str = "unsupported_group";
    /// Sent by one who joined a group call that already had `MAX_IN_CALL` people: they are not in it.
    pub const FULL: &str = "full";
    /// Not sent: this account, or the member, was removed from the group during the call.
    pub const REMOVED: &str = "removed";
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
    /// Outgoing: the invite went out, and nobody has answered.
    Offering,
    /// Incoming: it rings here.
    Ringing,
    /// This account is in the call: offers, answers and candidates go between it and each of the others.
    Connecting,
    /// A group call that goes on without this account, which can still join it ("Call in progress", boards 1.5.7 and
    /// 2.1.3). `reason` says why it is not in it: it rang out (`timeout`), was declined (`declined`), or this account
    /// left (`user_hangup`). Not live: another call can ring, and it ends when the last of the others leaves.
    Joinable { reason: String },
    /// Over. `reason` as `call.end` and `call.reject` carry it, or one of the reasons this device notes.
    Ended { reason: String },
}

impl CallState {
    pub fn live(&self) -> bool {
        matches!(
            self,
            CallState::Offering | CallState::Ringing | CallState::Connecting
        )
    }

    fn ended(&self) -> bool {
        matches!(self, CallState::Ended { .. })
    }
}

/// What one of the others sent this account for the media of their pair, once there is something.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteMedia {
    /// Their offer (when they joined first) or answer.
    pub sdp: Option<String>,
    /// Every candidate they sent, with their SDP or after.
    pub candidates: Vec<Candidate>,
}

/// How far the media engine got with a connection (docs/calls.md, "Media"). Pika's `Active` is `connected`.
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

/// One of the others in a call: who joined, and the media of this account's connection with them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Participant {
    pub account_id_hex: String,
    /// When they joined, by their clock: the invite's `ts_ms` for the caller, their `call.accept`'s for the others.
    #[specta(type = u32)] // a number in TypeScript, as `EpochMs`
    pub joined_at_ms: i64,
    pub remote: RemoteMedia,
    pub media: MediaState,
}

/// One call, as the front end sees it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Call {
    pub call_id: String,
    pub group_id_hex: String,
    /// In a chat of two the other person; in a group, who rang (this account, for its own call).
    pub peer_account_id_hex: String,
    pub direction: CallDirection,
    pub video: bool,
    pub state: CallState,
    /// When the invite was sent, in milliseconds since the Unix epoch, by the caller's clock.
    #[specta(type = u32)] // a number in TypeScript, as `EpochMs`
    pub invited_at_ms: i64,
    /// Whether the chat has more than two members: a group call, in a mesh of up to `MAX_IN_CALL`.
    pub group: bool,
    /// The others in the call, in the order they joined: the first `MAX_IN_CALL` to join, this account among them while
    /// it is in it (one who joined later is not in it). Also while it rings here, or goes on without this account.
    pub participants: Vec<Participant>,
    /// The call's media as a whole: `connected` while a connection with one of the others is up, `failed` when every
    /// connection failed, `waiting` otherwise.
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
    /// No longer sent since the mesh (#1013): every chat can call. Kept for the front end's words.
    NotOneToOne,
    /// The user refused the microphone when the call was placed or taken (Android's dialog, #1050). A call that rings
    /// here keeps ringing.
    NoMicrophone,
    /// A picture of the camera that is not a JPEG, or larger than 1280×720 (`video::I420::from_jpeg`).
    BadPicture,
    /// The group call has `MAX_IN_CALL` people in it already.
    Full,
    /// The system does not let the app record the screen: on macOS it is not allowed under Privacy & Security, Screen &
    /// System Audio Recording (#1068).
    NoScreenAccess,
    /// The screen cannot be shared: not on this device, or the screen or window is gone (#1068).
    ScreenUnavailable,
}

/// One of the others who joined a call, and this account's connection with them.
#[derive(Clone, Debug)]
struct Member {
    account: String,
    joined_at_ms: i64,
    remote: RemoteMedia,
    media: MediaState,
    /// Whether this side sent its offer or answer to them.
    sent_description: bool,
    candidate_messages_sent: u8,
}

impl Member {
    fn new(account: &str, joined_at_ms: i64) -> Self {
        Self {
            account: account.to_ascii_lowercase(),
            joined_at_ms,
            remote: RemoteMedia::default(),
            media: MediaState::Waiting,
            sent_description: false,
            candidate_messages_sent: 0,
        }
    }

    /// A new connection with them: this account joins again.
    fn reset(&mut self) {
        *self = Self::new(&self.account, self.joined_at_ms);
    }
}

/// What the machine holds per call.
#[derive(Clone, Debug)]
struct Entry {
    call_id: String,
    group_id_hex: String,
    peer: String,
    direction: CallDirection,
    video: bool,
    state: CallState,
    invited_at_ms: i64,
    /// The other members of the chat: who may speak for the call.
    others: Vec<String>,
    /// When this account joined, while it is in the call.
    joined_at_ms: Option<i64>,
    /// The others who joined and have not left, in no order: who is in the call is `admitted`.
    joined: Vec<Member>,
    /// The others who declined or left.
    gone: Vec<String>,
    /// Why the last of them declined or left: the call ends for that reason when nobody is left.
    last_reason: Option<String>,
    /// When it rings out, by this device's clock.
    ring_deadline_ms: i64,
    /// The `ts_ms` of the latest invite of the call sent or heard here: a "Ring again" (#1067) is a later one.
    rung_at_ms: i64,
    /// When it ended, by this device's clock.
    ended_at_ms: Option<i64>,
}

/// Who of a pair offers: the one who joined first, and of two who joined at the same moment the one whose id sorts
/// first. Both sides of the pair compare the same two values, so they agree.
fn before(a: (i64, &str), b: (i64, &str)) -> bool {
    a < b
}

impl Entry {
    fn group(&self) -> bool {
        self.others.len() > 1
    }

    /// Who is in the call: the first `MAX_IN_CALL` to join, this account among them when it has joined. Answers the
    /// indices into `joined` of the others in, in the order they joined, and whether this account is in.
    fn admitted(&self, me: &str) -> (Vec<usize>, bool) {
        let mut everyone: Vec<(i64, &str, Option<usize>)> = self
            .joined
            .iter()
            .enumerate()
            .map(|(index, member)| (member.joined_at_ms, member.account.as_str(), Some(index)))
            .collect();
        if let Some(at) = self.joined_at_ms {
            everyone.push((at, me, None));
        }
        everyone.sort();
        everyone.truncate(MAX_IN_CALL);
        let me_in = everyone.iter().any(|(_, _, index)| index.is_none());
        let others = everyone
            .into_iter()
            .filter_map(|(_, _, index)| index)
            .collect();
        (others, me_in)
    }

    fn view(&self, me: &str) -> Call {
        let (admitted, _) = self.admitted(me);
        let participants: Vec<Participant> = admitted
            .iter()
            .map(|&index| {
                let member = &self.joined[index];
                Participant {
                    account_id_hex: member.account.clone(),
                    joined_at_ms: member.joined_at_ms,
                    remote: member.remote.clone(),
                    media: member.media,
                }
            })
            .collect();
        let media = if participants
            .iter()
            .any(|p| p.media == MediaState::Connected)
        {
            MediaState::Connected
        } else if !participants.is_empty()
            && participants.iter().all(|p| p.media == MediaState::Failed)
        {
            MediaState::Failed
        } else {
            MediaState::Waiting
        };
        Call {
            call_id: self.call_id.clone(),
            group_id_hex: self.group_id_hex.clone(),
            peer_account_id_hex: self.peer.clone(),
            direction: self.direction,
            video: self.video,
            state: self.state.clone(),
            invited_at_ms: self.invited_at_ms,
            group: self.group(),
            participants,
            media,
        }
    }

    /// When this account joins, as its `call.accept` says: now, but after everyone it knows to be in the call already,
    /// whatever this device's clock says, so that they offer to it and it answers them.
    fn join_time(&self, now_ms: i64) -> i64 {
        self.joined
            .iter()
            .map(|member| member.joined_at_ms + 1)
            .fold(now_ms, i64::max)
    }

    fn member(&mut self, account: &str) -> Option<&mut Member> {
        self.joined
            .iter_mut()
            .find(|member| same(&member.account, account))
    }

    /// Whether one of the others may still answer: they neither joined nor said no, and it still rings.
    fn may_still_join(&self, now_ms: i64) -> bool {
        now_ms < self.ring_deadline_ms
            && self.others.iter().any(|other| {
                !self.gone.iter().any(|gone| same(gone, other))
                    && !self
                        .joined
                        .iter()
                        .any(|member| same(&member.account, other))
            })
    }

    fn end(&mut self, reason: &str, now_ms: i64) {
        self.state = CallState::Ended {
            reason: reason.to_owned(),
        };
        self.ended_at_ms = Some(now_ms);
    }

    fn signal(&self, body: Body, now_ms: i64) -> Outgoing {
        Outgoing {
            group_id_hex: self.group_id_hex.clone(),
            signal: Signal {
                call_id: self.call_id.clone(),
                ts_ms: now_ms,
                body,
            },
        }
    }

    /// This account leaves the call it is in (or stops ringing) for `why`: a group call that others are still in goes
    /// on without it, and it can join again; any other call ends.
    fn leave(&mut self, me: &str, why: &str, now_ms: i64) {
        self.joined_at_ms = None;
        let others_in = !self.admitted(me).0.is_empty();
        if self.group() && others_in {
            self.state = CallState::Joinable {
                reason: why.to_owned(),
            };
        } else {
            self.end(why, now_ms);
        }
    }

    /// After one of the others joined, declined, left or was removed: a call with nobody left to talk to ends. Answers
    /// what to send.
    fn settle(&mut self, me: &str, now_ms: i64) -> Option<Outgoing> {
        let (admitted, me_in) = self.admitted(me);
        match self.state {
            CallState::Offering | CallState::Connecting if self.joined_at_ms.is_some() => {
                if !me_in {
                    // Others joined first: the call is full, and this account is not in it. They are told, so that
                    // nobody waits for it.
                    self.end(reason::FULL, now_ms);
                    return Some(self.signal(
                        Body::End {
                            reason: reason::FULL.to_owned(),
                        },
                        now_ms,
                    ));
                }
                if !admitted.is_empty() || self.may_still_join(now_ms) {
                    return None;
                }
                let why = self
                    .last_reason
                    .clone()
                    .unwrap_or_else(|| reason::TIMEOUT.to_owned());
                self.end(&why, now_ms);
                // In a group, those it still rings for hear that the last one left; in a call of two the other side
                // ended it.
                self.group().then(|| {
                    self.signal(
                        Body::End {
                            reason: why.clone(),
                        },
                        now_ms,
                    )
                })
            }
            CallState::Ringing | CallState::Joinable { .. } if admitted.is_empty() => {
                let why = self
                    .last_reason
                    .clone()
                    .unwrap_or_else(|| reason::TIMEOUT.to_owned());
                self.end(&why, now_ms);
                None
            }
            _ => None,
        }
    }
}

/// One account's calls. At most one is live at a time; group calls without this account, and ended ones for
/// `ENDED_KEPT_MS`, stay beside it.
pub struct Machine {
    me: String,
    entries: Vec<Entry>,
    /// The other members of each chat, as the account's calls service last read them.
    rosters: HashMap<String, Vec<String>>,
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

    fn of(send: Option<Outgoing>, changed: bool) -> Self {
        Self {
            send: send.into_iter().collect(),
            changed,
        }
    }
}

/// Those a "Ring again" names as in the call (#1067) whom `entry` does not have yet: members of its chat, not this
/// account, with when they joined.
fn add_in_call(entry: &mut Entry, me: &str, in_call: &[InCall]) {
    for InCall { id, at } in in_call {
        if same(id, me)
            || entry.member(id).is_some()
            || !entry.others.iter().any(|other| same(other, id))
        {
            continue;
        }
        entry.gone.retain(|gone| !same(gone, id));
        entry.joined.push(Member::new(id, *at));
    }
}

fn same(a: &str, b: &str) -> bool {
    a.eq_ignore_ascii_case(b)
}

fn lower(accounts: &[&str]) -> Vec<String> {
    accounts
        .iter()
        .map(|account| account.to_ascii_lowercase())
        .collect()
}

impl Machine {
    /// The account's id in hex: signals it sent from another device are told apart by it.
    pub fn new(me: &str) -> Self {
        Self {
            me: me.to_ascii_lowercase(),
            entries: Vec::new(),
            rosters: HashMap::new(),
        }
    }

    /// The account's id, in lowercase hex.
    pub fn me(&self) -> &str {
        &self.me
    }

    /// The calls, live, going on without this account, and recently ended, oldest first.
    pub fn calls(&self) -> Vec<Call> {
        self.entries
            .iter()
            .map(|entry| entry.view(&self.me))
            .collect()
    }

    /// The accept of a call could not be sent: it rings here again, as Pika's stays ringing. True when it did.
    pub fn accept_failed(&mut self, call_id: &str) -> bool {
        match self.find(call_id) {
            Some(entry)
                if entry.state == CallState::Connecting
                    && entry.direction == CallDirection::Incoming
                    && !entry.joined.iter().any(|member| member.sent_description) =>
            {
                entry.state = CallState::Ringing;
                entry.joined_at_ms = None;
                true
            }
            _ => false,
        }
    }

    /// What the media engine says of this account's connection with `peer` in a call it is in. True when that changed
    /// the list: a call that is over, or not taken, keeps what it had.
    pub fn set_media(&mut self, call_id: &str, peer: &str, media: MediaState) -> bool {
        let Some(entry) = self.find(call_id) else {
            return false;
        };
        if entry.state != CallState::Connecting {
            return false;
        }
        match entry.member(peer) {
            Some(member) if member.media != media => {
                member.media = media;
                true
            }
            _ => false,
        }
    }

    /// Whether this account offers to `peer` in the call `call_id`, which both are in: the one who joined first of a
    /// pair offers. `None` while either is not in it.
    pub fn offers_to(&self, call_id: &str, peer: &str) -> Option<bool> {
        let entry = self
            .entries
            .iter()
            .find(|entry| entry.call_id == call_id && entry.state == CallState::Connecting)?;
        let mine = entry.joined_at_ms?;
        let (admitted, me_in) = entry.admitted(&self.me);
        let member = admitted
            .into_iter()
            .map(|index| &entry.joined[index])
            .find(|member| same(&member.account, peer))?;
        me_in.then(|| {
            before(
                (mine, self.me.as_str()),
                (member.joined_at_ms, member.account.as_str()),
            )
        })
    }

    /// Whether `call_id` is a live call of this account.
    pub fn is_live(&self, call_id: &str) -> bool {
        self.entries
            .iter()
            .any(|entry| entry.call_id == call_id && entry.state.live())
    }

    fn live(&self) -> Option<&Entry> {
        self.entries.iter().find(|entry| entry.state.live())
    }

    fn find(&mut self, call_id: &str) -> Option<&mut Entry> {
        self.entries
            .iter_mut()
            .find(|entry| entry.call_id == call_id)
    }

    fn live_call(&mut self, call_id: &str) -> Result<&mut Entry, CallProblem> {
        self.find(call_id)
            .filter(|entry| entry.state.live())
            .ok_or(CallProblem::NotFound)
    }

    /// The other members of `group_id_hex`, as the calls service read them. Without, a chat is taken for one of two,
    /// whose other member is whoever sent its invite.
    fn roster(&self, group_id_hex: &str, sender: &str) -> Vec<String> {
        self.rosters
            .get(&group_id_hex.to_ascii_lowercase())
            .cloned()
            .unwrap_or_else(|| vec![sender.to_ascii_lowercase()])
    }

    /// Rings the other members of `group_id_hex`, as Pika's `start_call_internal`: refused while another call is live.
    /// `others` are the chat's members but this account.
    pub fn start(
        &mut self,
        call_id: String,
        group_id_hex: &str,
        others: &[&str],
        video: bool,
        now_ms: i64,
    ) -> Result<(Call, Effects), CallProblem> {
        if self.live().is_some() {
            return Err(CallProblem::Busy);
        }
        let others = lower(others);
        let group_id_hex = group_id_hex.to_ascii_lowercase();
        self.rosters.insert(group_id_hex.clone(), others.clone());
        let peer = match others.as_slice() {
            [peer] => peer.clone(),
            _ => self.me.clone(),
        };
        let entry = Entry {
            call_id: call_id.clone(),
            group_id_hex,
            peer,
            direction: CallDirection::Outgoing,
            video,
            state: CallState::Offering,
            invited_at_ms: now_ms,
            others,
            joined_at_ms: Some(now_ms),
            joined: Vec::new(),
            gone: Vec::new(),
            last_reason: None,
            ring_deadline_ms: now_ms + RING_TIMEOUT_MS,
            rung_at_ms: now_ms,
            ended_at_ms: None,
        };
        let group = entry.group();
        let invite = entry.signal(
            Body::Invite {
                video,
                group,
                in_call: Vec::new(),
            },
            now_ms,
        );
        let call = entry.view(&self.me);
        self.entries.push(entry);
        Ok((call, Effects::of(Some(invite), true)))
    }

    /// Takes a call that rings here, or joins a group call that goes on without this account. Refused when the call
    /// has `MAX_IN_CALL` people in it already, or, for a group call that no longer rings, while another call is live.
    pub fn accept(&mut self, call_id: &str, now_ms: i64) -> Result<Effects, CallProblem> {
        let busy = self.live().is_some_and(|live| live.call_id != call_id);
        let me = self.me.clone();
        let entry = self
            .find(call_id)
            .filter(|entry| !entry.state.ended())
            .ok_or(CallProblem::NotFound)?;
        match entry.state {
            CallState::Ringing => {}
            CallState::Joinable { .. } if busy => return Err(CallProblem::Busy),
            CallState::Joinable { .. } => {}
            _ => return Err(CallProblem::WrongState),
        }
        if entry.admitted(&me).0.len() >= MAX_IN_CALL {
            return Err(CallProblem::Full);
        }
        let joined_at = entry.join_time(now_ms);
        entry.state = CallState::Connecting;
        entry.joined_at_ms = Some(joined_at);
        for member in &mut entry.joined {
            member.reset();
        }
        Ok(Effects::of(
            Some(entry.signal(Body::Accept, joined_at)),
            true,
        ))
    }

    /// Declines a call that rings here: the caller is told. A group call that others are in goes on without this
    /// account, which can still join it; any other ends here at once.
    pub fn decline(&mut self, call_id: &str, now_ms: i64) -> Result<Effects, CallProblem> {
        let me = self.me.clone();
        let entry = self.live_call(call_id)?;
        if entry.state != CallState::Ringing {
            return Err(CallProblem::WrongState);
        }
        entry.leave(&me, reason::DECLINED, now_ms);
        let reject = entry.signal(
            Body::Reject {
                reason: reason::DECLINED.to_owned(),
            },
            now_ms,
        );
        Ok(Effects::of(Some(reject), true))
    }

    /// "Ring again" in the "Add people" sheet of a group call (#1067): sends `call.invite` again under the call's id, so
    /// that the members who are not in it ring again (those who declined, left or let it ring out, and members added to
    /// the group since). The invite names everyone in the call. The call rings for another `RING_TIMEOUT_MS` from now.
    /// Refused unless this account is in a group call (`wrongState`, `notFound`), when the call is full (`full`), or
    /// when every other member is in it already (`wrongState`).
    pub fn ring_again(&mut self, call_id: &str, now_ms: i64) -> Result<Effects, CallProblem> {
        let me = self.me.clone();
        let entry = self.live_call(call_id)?;
        if !entry.group() || entry.joined_at_ms.is_none() {
            return Err(CallProblem::WrongState);
        }
        let (admitted, _) = entry.admitted(&me);
        if admitted.len() + 1 >= MAX_IN_CALL {
            return Err(CallProblem::Full);
        }
        let nobody_out = entry.others.iter().all(|other| {
            admitted
                .iter()
                .any(|&index| same(&entry.joined[index].account, other))
        });
        if nobody_out {
            return Err(CallProblem::WrongState);
        }
        let mine = entry.joined_at_ms.unwrap_or(now_ms);
        let mut in_call = vec![InCall {
            id: me.clone(),
            at: mine,
        }];
        in_call.extend(admitted.iter().map(|&index| InCall {
            id: entry.joined[index].account.clone(),
            at: entry.joined[index].joined_at_ms,
        }));
        // Those who said no may answer again, until it rings out once more.
        entry.gone.clear();
        entry.ring_deadline_ms = entry.ring_deadline_ms.max(now_ms + RING_TIMEOUT_MS);
        entry.rung_at_ms = now_ms;
        let invite = entry.signal(
            Body::Invite {
                video: entry.video,
                group: true,
                in_call,
            },
            now_ms,
        );
        Ok(Effects::of(Some(invite), false))
    }

    /// Hangs up a live call, in any state, and the others are told. A group call that others are still in goes on
    /// without this account; any other ends here at once.
    pub fn hang_up(&mut self, call_id: &str, now_ms: i64) -> Result<Effects, CallProblem> {
        self.end_with(call_id, reason::USER_HANGUP, now_ms)
    }

    /// Leaves a live call for `why`, as `hang_up`, and tells the others.
    pub fn end_with(
        &mut self,
        call_id: &str,
        why: &str,
        now_ms: i64,
    ) -> Result<Effects, CallProblem> {
        let me = self.me.clone();
        let entry = self.live_call(call_id)?;
        entry.leave(&me, why, now_ms);
        let end = entry.signal(
            Body::End {
                reason: why.to_owned(),
            },
            now_ms,
        );
        Ok(Effects::of(Some(end), true))
    }

    /// Ends a call whose invite could not be sent, without telling anyone.
    pub fn failed(&mut self, call_id: &str, now_ms: i64) -> bool {
        match self.live_call(call_id) {
            Ok(entry) => {
                entry.end(reason::PUBLISH_FAILED, now_ms);
                true
            }
            Err(_) => false,
        }
    }

    /// Sends this side's offer, answer or late candidates to one of the others in the call (`to` in `body`; in a call
    /// of two it may be left out). Of each pair the one who joined first offers and the other answers, each once; then
    /// at most `MOST_CANDIDATE_MESSAGES` more with candidates found late.
    pub fn media(
        &mut self,
        call_id: &str,
        body: Body,
        now_ms: i64,
    ) -> Result<Effects, CallProblem> {
        let me = self.me.clone();
        let entry = self.live_call(call_id)?;
        if entry.state != CallState::Connecting {
            return Err(CallProblem::WrongState);
        }
        // `to` travels as given: a call of two may leave it out, as builds before the mesh do.
        let to = match body.to() {
            Some(to) => to.to_ascii_lowercase(),
            None if !entry.group() => entry.peer.clone(),
            None => return Err(CallProblem::WrongState),
        };
        let (admitted, _) = entry.admitted(&me);
        let Some(index) = admitted
            .into_iter()
            .find(|&index| same(&entry.joined[index].account, &to))
        else {
            return Err(CallProblem::WrongState);
        };
        let my_turn = (entry.joined_at_ms.unwrap_or(i64::MAX), me.as_str());
        let member = &mut entry.joined[index];
        let offers = before(my_turn, (member.joined_at_ms, member.account.as_str()));
        match body {
            Body::Offer { .. } if offers && !member.sent_description => {
                member.sent_description = true;
            }
            Body::Answer { .. } if !offers && !member.sent_description => {
                member.sent_description = true;
            }
            Body::Candidates { .. }
                if member.sent_description
                    && member.candidate_messages_sent < MOST_CANDIDATE_MESSAGES =>
            {
                member.candidate_messages_sent += 1;
            }
            _ => return Err(CallProblem::WrongState),
        }
        Ok(Effects::of(Some(entry.signal(body, now_ms)), false))
    }

    /// The other members of `group_id_hex` are now `others`; `member` says whether this account still is one. A call in
    /// a group this account was removed from ends here (`removed`); the others removed from it drop out of its calls.
    pub fn members(
        &mut self,
        group_id_hex: &str,
        others: &[&str],
        member: bool,
        now_ms: i64,
    ) -> Effects {
        let group_id_hex = group_id_hex.to_ascii_lowercase();
        let others = lower(others);
        self.rosters.insert(group_id_hex.clone(), others.clone());
        let me = self.me.clone();
        let mut effects = Effects::default();
        for entry in &mut self.entries {
            if entry.group_id_hex != group_id_hex || entry.state.ended() {
                continue;
            }
            if !member {
                entry.joined_at_ms = None;
                entry.end(reason::REMOVED, now_ms);
                effects.changed = true;
                continue;
            }
            let before = entry.joined.len();
            entry
                .joined
                .retain(|joined| others.iter().any(|other| same(other, &joined.account)));
            for gone in entry
                .others
                .iter()
                .filter(|other| !others.iter().any(|now| same(now, other)))
            {
                entry.gone.push(gone.clone());
            }
            if entry.joined.len() != before {
                entry.last_reason = Some(reason::REMOVED.to_owned());
                effects.changed = true;
            }
            entry.others = others.clone();
            if let Some(send) = entry.settle(&me, now_ms) {
                effects.send.push(send);
            }
            effects.changed |= entry.state.ended();
        }
        effects
    }

    /// A call signal arrived in `group_id_hex` from `sender`, an account id in hex. Stale signals, signals of calls
    /// this device does not know, from someone who is not a member of the call's chat, and signals out of turn change
    /// nothing.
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
        if let Body::Invite { video, in_call, .. } = signal.body {
            if self.find(&signal.call_id).is_some() {
                return self.rung_again(
                    group_id_hex,
                    sender,
                    &signal.call_id,
                    signal.ts_ms,
                    &in_call,
                    now_ms,
                );
            }
            return self.invited(
                group_id_hex,
                sender,
                signal.call_id,
                signal.ts_ms,
                video,
                &in_call,
                now_ms,
            );
        }
        let me = self.me.clone();
        let Some(entry) = self.find(&signal.call_id) else {
            return Effects::default();
        };
        // Only the other members of the call's chat, in that chat, speak for it.
        if !same(&entry.group_id_hex, group_id_hex)
            || !entry.others.iter().any(|other| same(other, sender))
            || entry.state.ended()
        {
            return Effects::default();
        }
        let sender = sender.to_ascii_lowercase();
        match signal.body {
            Body::Accept => {
                if entry.member(&sender).is_some() {
                    return Effects::default();
                }
                entry.gone.retain(|gone| !same(gone, &sender));
                entry.joined.push(Member::new(&sender, signal.ts_ms));
                if entry.state == CallState::Offering {
                    entry.state = CallState::Connecting;
                }
                let send = entry.settle(&me, now_ms);
                Effects::of(send, true)
            }
            Body::Reject { reason } => {
                if entry.member(&sender).is_some() {
                    return Effects::default();
                }
                entry.gone.push(sender);
                entry.last_reason = Some(reason);
                let send = entry.settle(&me, now_ms);
                Effects::of(send, entry.state.ended())
            }
            Body::End { reason } => {
                let was_in = entry.member(&sender).is_some();
                entry
                    .joined
                    .retain(|member| !same(&member.account, &sender));
                entry.gone.push(sender);
                entry.last_reason = Some(reason);
                let send = entry.settle(&me, now_ms);
                Effects::of(send, was_in || entry.state.ended())
            }
            body @ (Body::Offer { .. } | Body::Answer { .. } | Body::Candidates { .. }) => {
                let for_me = match body.to() {
                    Some(to) => same(to, &me),
                    None => !entry.group(),
                };
                if !for_me || entry.state != CallState::Connecting {
                    return Effects::default();
                }
                let (admitted, me_in) = entry.admitted(&me);
                let Some(index) = admitted
                    .into_iter()
                    .find(|&index| same(&entry.joined[index].account, &sender))
                else {
                    return Effects::default();
                };
                if !me_in {
                    return Effects::default();
                }
                let my_turn = (entry.joined_at_ms.unwrap_or(i64::MAX), me.as_str());
                let member = &mut entry.joined[index];
                let they_offer = before((member.joined_at_ms, member.account.as_str()), my_turn);
                let taken = match body {
                    Body::Offer {
                        sdp, candidates, ..
                    } if they_offer && member.remote.sdp.is_none() => {
                        member.remote.sdp = Some(sdp);
                        member.remote.candidates.extend(candidates);
                        true
                    }
                    Body::Answer {
                        sdp, candidates, ..
                    } if !they_offer && member.remote.sdp.is_none() => {
                        member.remote.sdp = Some(sdp);
                        member.remote.candidates.extend(candidates);
                        true
                    }
                    Body::Candidates { candidates, .. } if member.remote.sdp.is_some() => {
                        member.remote.candidates.extend(candidates);
                        true
                    }
                    _ => false,
                };
                Effects::of(None, taken)
            }
            Body::Invite { .. } => Effects::default(),
        }
    }

    /// An invite of a call this device knows: the same invite again, one of a call that ended here, or a "Ring again"
    /// (#1067) from one who is in a group call. The last rings a group call that goes on without this account again, as
    /// a call that rings here, while no other call is live; a call that still rings here rings on for the new invite's
    /// time. Whom the invite names as in the call and this side had not heard join are in it from now on.
    fn rung_again(
        &mut self,
        group_id_hex: &str,
        sender: &str,
        call_id: &str,
        ts_ms: i64,
        in_call: &[InCall],
        now_ms: i64,
    ) -> Effects {
        let busy = self.live().is_some_and(|live| live.call_id != call_id);
        let me = self.me.clone();
        let Some(entry) = self.find(call_id) else {
            return Effects::default();
        };
        if in_call.is_empty()
            || ts_ms <= entry.rung_at_ms
            || !entry.group()
            || !same(&entry.group_id_hex, group_id_hex)
            || !entry.others.iter().any(|other| same(other, sender))
        {
            return Effects::default();
        }
        let ring_deadline_ms = ts_ms.min(now_ms) + RING_TIMEOUT_MS;
        let rings_again = match entry.state {
            CallState::Joinable { .. } => !busy && ring_deadline_ms > now_ms,
            CallState::Ringing => true,
            _ => false,
        };
        if !rings_again {
            return Effects::default();
        }
        entry.rung_at_ms = ts_ms;
        add_in_call(entry, &me, in_call);
        entry.ring_deadline_ms = entry.ring_deadline_ms.max(ring_deadline_ms);
        if matches!(entry.state, CallState::Joinable { .. }) {
            entry.state = CallState::Ringing;
            entry.direction = CallDirection::Incoming;
            entry.peer = sender.to_ascii_lowercase();
            entry.ring_deadline_ms = ring_deadline_ms;
        }
        Effects::changed_only()
    }

    #[allow(clippy::too_many_arguments)]
    fn invited(
        &mut self,
        group_id_hex: &str,
        sender: &str,
        call_id: String,
        ts_ms: i64,
        video: bool,
        in_call: &[InCall],
        now_ms: i64,
    ) -> Effects {
        let others = self.roster(group_id_hex, sender);
        if !others.iter().any(|other| same(other, sender)) {
            return Effects::default();
        }
        let ring_deadline_ms = ts_ms.min(now_ms) + RING_TIMEOUT_MS;
        if ring_deadline_ms <= now_ms {
            return Effects::default();
        }
        let mut accept_at_once = false;
        if let Some(live) = self.live() {
            let glare = live.direction == CallDirection::Outgoing
                && live.state == CallState::Offering
                && same(&live.group_id_hex, group_id_hex);
            if !glare {
                // Busy: the caller hears so, and nothing rings here.
                let reject = Signal {
                    call_id,
                    ts_ms: now_ms,
                    body: Body::Reject {
                        reason: reason::BUSY.to_owned(),
                    },
                };
                return Effects::of(
                    Some(Outgoing {
                        group_id_hex: group_id_hex.to_owned(),
                        signal: reject,
                    }),
                    false,
                );
            }
            // Both called at once in the same chat. Everyone keeps the call whose id sorts first: the other side gives up
            // its own call when this side's invite arrives there, and takes this one.
            if live.call_id < call_id {
                return Effects::default();
            }
            let own = live.call_id.clone();
            if let Some(entry) = self.find(&own) {
                entry.joined_at_ms = None;
                entry.end(reason::GLARE, now_ms);
            }
            accept_at_once = true;
        }
        let peer = sender.to_ascii_lowercase();
        let mut entry = Entry {
            call_id: call_id.clone(),
            group_id_hex: group_id_hex.to_ascii_lowercase(),
            peer: peer.clone(),
            direction: CallDirection::Incoming,
            video,
            state: CallState::Ringing,
            invited_at_ms: ts_ms,
            others,
            joined_at_ms: None,
            joined: vec![Member::new(&peer, ts_ms)],
            gone: Vec::new(),
            last_reason: None,
            ring_deadline_ms,
            rung_at_ms: ts_ms,
            ended_at_ms: None,
        };
        // A "Ring again" of a call this device never heard of (#1067): a member added since its first invite. Who is in
        // it is as the invite says; the one who rang joined when it says too.
        if entry.group() && !in_call.is_empty() {
            entry.joined.clear();
            add_in_call(&mut entry, &self.me, in_call);
            if entry.member(&peer).is_none() {
                entry.joined.push(Member::new(&peer, ts_ms));
            }
        }
        let mut send = None;
        if accept_at_once {
            let joined_at = entry.join_time(now_ms);
            entry.state = CallState::Connecting;
            entry.joined_at_ms = Some(joined_at);
            send = Some(entry.signal(Body::Accept, joined_at));
        }
        self.entries.push(entry);
        Effects::of(send, true)
    }

    /// A signal the account sent from another of its devices, or this device's own coming back. Only one matters: the
    /// other device answered a call that rings here too.
    fn sent_by_own_device(&mut self, group_id_hex: &str, signal: Signal, now_ms: i64) -> Effects {
        let Some(entry) = self.find(&signal.call_id) else {
            return Effects::default();
        };
        if entry.state != CallState::Ringing || !same(&entry.group_id_hex, group_id_hex) {
            return Effects::default();
        }
        let why = match signal.body {
            Body::Accept => reason::ANSWERED_ELSEWHERE,
            Body::Reject { .. } => reason::DECLINED_ELSEWHERE,
            _ => return Effects::default(),
        };
        entry.end(why, now_ms);
        Effects::changed_only()
    }

    /// The time passed: calls that rang out end, as Pika's `handle_call_offer_timeout`, and the other side is told; a
    /// group call that rang out here goes on without this account while others are in it; a group call this account is
    /// alone in once nobody else can answer ends; ended calls older than `ENDED_KEPT_MS` leave the list.
    pub fn tick(&mut self, now_ms: i64) -> Effects {
        let me = self.me.clone();
        let mut effects = Effects::default();
        for entry in &mut self.entries {
            let rang_out = now_ms >= entry.ring_deadline_ms;
            match entry.state {
                CallState::Offering if rang_out => {
                    entry.end(reason::TIMEOUT, now_ms);
                    effects.changed = true;
                    effects.send.push(entry.signal(
                        Body::End {
                            reason: reason::TIMEOUT.to_owned(),
                        },
                        now_ms,
                    ));
                }
                CallState::Ringing if rang_out && entry.group() => {
                    // Nothing is sent: the caller and the others are not waiting for this account.
                    entry.leave(&me, reason::TIMEOUT, now_ms);
                    effects.changed = true;
                }
                CallState::Ringing if rang_out => {
                    entry.end(reason::TIMEOUT, now_ms);
                    effects.changed = true;
                    effects.send.push(entry.signal(
                        Body::End {
                            reason: reason::TIMEOUT.to_owned(),
                        },
                        now_ms,
                    ));
                }
                CallState::Connecting if rang_out && entry.group() => {
                    if let Some(send) = entry.settle(&me, now_ms) {
                        effects.send.push(send);
                    }
                    effects.changed |= entry.state.ended();
                }
                _ => {}
            }
        }
        let before = self.entries.len();
        self.entries.retain(|entry| {
            entry
                .ended_at_ms
                .is_none_or(|at| !entry.state.ended() || now_ms - at < ENDED_KEPT_MS)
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

#[cfg(test)]
#[path = "mesh_tests.rs"]
mod mesh_tests;

#[cfg(test)]
#[path = "ring_again_tests.rs"]
mod ring_again_tests;
