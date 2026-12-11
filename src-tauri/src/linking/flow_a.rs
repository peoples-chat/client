// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no keyless linking. Built from docs/device-linking-protocol.md sections 6.2 (flow
// A), 6.5 (the frames), 6.7 (the device-group step) and 6.8 (the limits).
//! Flow A: the new device (Target) shows a code, the old device (Source) scans it.
//!
//! | # | From | Body |
//! | --- | --- | --- |
//! | A1 | Source | `Se_pub (32) ‖ source_nonce (16) ‖ tag_s` |
//! | A2 | Target | `tag_t` |
//!
//! Then the sealed frames: S1 Hello from the Target, S2 Identity from the Source after the user's approval, S3 Installed
//! from the Target, and S4 Link check both ways for MDK's pairing (6.7). S5 Abort from either side ends it.
//!
//! A join (spike #474), when the Target already signed in with the key: S6 Join in place of S1, S8 Join heard from the
//! Source at once, S7 Go in place of S2 after the approval, no S3, then S4 as above.
//!
//! The Target ignores a wrong A1 tag until the eighth, which ends the session; a second, different valid A1 ends it at any
//! time ("two answers"). The Source ignores an A2 whose tag is wrong: anybody can send one to its key.

use std::{fmt, time::Duration};

use nostr::prelude::PublicKey;
use zeroize::Zeroizing;

use super::{
    Purpose, Role,
    frame::{AbortReason, Frame, Go, Greeting, Identity},
    limits::{self, Answers, Verdict, WrongTags},
    qr::{QrCode, Rid},
    schedule::{EphemeralKey, SessionKeys, Transcript},
    session::{Received, Relays, Session, SessionError},
    wire::{Address, MessageType},
};

/// Why a flow ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum FlowError {
    #[error(transparent)]
    Session(#[from] SessionError),
    /// The scanner heard no answer in time (section 7: the camera again).
    #[error("no answer to the code")]
    NoAnswer,
    /// The eighth wrong tag on an opening message.
    #[error("too many wrong tags")]
    WrongTags,
    /// Two different valid answers to one code.
    #[error("two devices answered")]
    TwoAnswers,
    /// The peer ended it, with its reason.
    #[error("the other device stopped")]
    Aborted(AbortReason),
    /// A frame that is not the one this step expects.
    #[error("an unexpected frame")]
    Unexpected,
    /// S2 named a key that is not a key, or not the account's.
    #[error("a key that does not install")]
    BadIdentity,
    /// The scanned code's key gives no shared secret (low order).
    #[error("a code without a usable key")]
    BadCode,
    /// Flow B: the Target's B3 does not match its commitment, or its key gives no shared secret (6.3).
    #[error("a key that does not match its commitment")]
    BadReveal,
    /// Flow B: the peer's B5 does not confirm the session (6.3).
    #[error("a confirmation that does not verify")]
    BadConfirmation,
    /// A join: the Source did not acknowledge S6 in time. An older Source drops S6 unread and waits for an S1 that
    /// never comes (spike #474, section 2).
    #[error("the other device does not know joins")]
    OldPeer,
}

/// One code a device shows: its fresh X25519 key and the code. Both are secret; a new one every two minutes. The Target
/// shows one in flow A, the Source in flow B.
pub struct ShownCode {
    pub(super) key: EphemeralKey,
    pub(super) code: QrCode,
}

impl fmt::Debug for ShownCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("ShownCode { .. }")
    }
}

impl ShownCode {
    /// A fresh key and secret. The hints must be `wss://` addresses, at most two.
    pub fn new(relay_hints: Vec<String>) -> Self {
        let key = EphemeralKey::generate();
        let code = QrCode::new(Role::Target, key.public(), relay_hints);
        Self { key, code }
    }

    /// Flow B's: the Source's fresh key and secret.
    pub fn source(relay_hints: Vec<String>) -> Self {
        let key = EphemeralKey::generate();
        let code = QrCode::new(Role::Source, key.public(), relay_hints);
        Self { key, code }
    }

    /// From given parts: for tests.
    pub fn from_parts(key: EphemeralKey, qr_secret: [u8; 16]) -> Self {
        Self::from_parts_as(Role::Target, key, qr_secret)
    }

    /// From given parts, shown by `shower`: for tests.
    pub fn from_parts_as(shower: Role, key: EphemeralKey, qr_secret: [u8; 16]) -> Self {
        let code = QrCode::with_secret(shower, key.public(), qr_secret, vec![]);
        Self { key, code }
    }

    /// The text of the QR code. Secret: never log it.
    pub fn text(&self) -> Zeroizing<String> {
        self.code.encode()
    }

    pub fn rid(&self) -> Rid {
        self.code.rid()
    }

    pub fn relay_hints(&self) -> &[String] {
        &self.code.relay_hints
    }
}

/// A1's body: `Se_pub ‖ source_nonce ‖ tag_s`.
pub fn a1_body(se_pub: &[u8; 32], source_nonce: &[u8; 16], tag_s: &[u8; 32]) -> Vec<u8> {
    let mut body = Vec::with_capacity(MessageType::A1.body_len());
    body.extend_from_slice(se_pub);
    body.extend_from_slice(source_nonce);
    body.extend_from_slice(tag_s);
    body
}

/// What the Target makes of an A1: the keys when its tag is right. None for a wrong tag or a low-order key, which are
/// the same to the caller: junk to count.
fn target_keys(
    shown: &ShownCode,
    purpose: Purpose,
    from: &PublicKey,
    body: &[u8],
) -> Option<SessionKeys> {
    let se_pub: [u8; 32] = body[..32].try_into().expect("A1 has its length");
    let nonce: [u8; 16] = body[32..48].try_into().expect("A1 has its length");
    let tag = &body[48..80];
    let transcript = Transcript::scan(
        purpose,
        shown.rid(),
        &shown.code.shower_pub,
        &se_pub,
        &nonce,
        &from.to_bytes(),
    );
    let keys = SessionKeys::derive(&shown.key, &se_pub, shown.code.qr_secret(), transcript).ok()?;
    keys.verify_tag(Role::Source, tag).then_some(keys)
}

/// The Target's watch over first messages to its code, for as long as the session lives: wrong tags are counted, and a
/// second valid answer ends the session.
pub(super) struct Watch {
    shown: ShownCode,
    purpose: Purpose,
    wrong: WrongTags,
    answers: Answers<(PublicKey, Vec<u8>)>,
}

impl Watch {
    /// Checks a first message. `Ok(Some(keys))` for the session's answer, `Ok(None)` for one to ignore.
    fn opening(&mut self, received: &Received) -> Result<Option<SessionKeys>, FlowError> {
        if received.message.kind != MessageType::A1 {
            return Ok(None);
        }
        let Some(keys) = target_keys(
            &self.shown,
            self.purpose,
            &received.from,
            &received.message.body,
        ) else {
            return match self.wrong.wrong() {
                Verdict::Continue => Ok(None),
                Verdict::End => Err(FlowError::WrongTags),
            };
        };
        let first = !self.answers.answered();
        match self
            .answers
            .valid((received.from, received.message.body.clone()))
        {
            Verdict::End => Err(FlowError::TwoAnswers),
            // The same answer again (another relay, a repeat) changes nothing.
            Verdict::Continue => Ok(first.then_some(keys)),
        }
    }
}

/// The watch over first messages to a shown code that a channel keeps: flow A's Target over A1s, flow B's Source over
/// B1s (until it sends S2).
pub(super) enum Openings {
    A(Watch),
    B(super::flow_b::Knocks),
}

impl Openings {
    fn check(&mut self, received: &Received) -> Result<(), FlowError> {
        match self {
            Self::A(watch) => watch.opening(received).map(|_| ()),
            Self::B(knocks) => knocks.opening(received).map(|_| ()),
        }
    }
}

/// The handshake is done: frames go both ways, sealed. Both sides end up here.
pub struct Channel<R: Relays> {
    pub(super) session: Session<R>,
    pub(super) keys: SessionKeys,
    pub(super) role: Role,
    pub(super) watch: Option<Openings>,
}

impl<R: Relays> fmt::Debug for Channel<R> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Channel { .. }")
    }
}

impl<R: Relays> Channel<R> {
    pub fn role(&self) -> Role {
        self.role
    }

    /// The channel now ends after `lasts` from now: the next stage of 6.8.
    pub fn extend(&mut self, lasts: Duration) {
        self.session.extend(lasts);
    }

    pub async fn send(&mut self, frame: &Frame) -> Result<(), FlowError> {
        Ok(self.session.send_frame(frame).await?)
    }

    /// Tells the peer the session ended, as far as the relays let it. Nothing depends on it arriving.
    pub async fn abort(mut self, reason: AbortReason) {
        let _ = self.session.send_frame(&Frame::Abort(reason)).await;
        self.close().await;
    }

    /// The peer's next frame. An abort ends the channel as `Aborted`. Ignored without a word: frames that do not open,
    /// anything that is not a frame, and on the Target, repeats of the answer; a second answer or the eighth wrong tag
    /// ends it.
    pub async fn next(&mut self) -> Result<Frame, FlowError> {
        loop {
            let received = self.session.recv().await?;
            if matches!(received.address, Address::Rid(_)) {
                if let Some(watch) = self.watch.as_mut() {
                    watch.check(&received)?;
                }
                continue;
            }
            if !received.message.kind.is_sealed() {
                continue;
            }
            match self.session.open_frame(&received) {
                Ok(Frame::Abort(reason)) => return Err(FlowError::Aborted(reason)),
                Ok(frame) => return Ok(frame),
                Err(_) => continue,
            }
        }
    }

    /// The peer's next frame, which must be of `kind`.
    pub(super) async fn expect(&mut self, kind: MessageType) -> Result<Frame, FlowError> {
        let frame = self.next().await?;
        if frame.kind() == kind {
            Ok(frame)
        } else {
            Err(FlowError::Unexpected)
        }
    }

    /// This side's tag of 6.7 step 4, over MDK's seven emoji indexes and the new device's KeyPackage reference.
    pub fn bind_tag(&self, emoji: &[u8; 7], key_package_ref: &[u8]) -> [u8; 32] {
        self.keys.bind_tag(self.role, emoji, key_package_ref)
    }

    /// Checks the peer's tag of 6.7 step 4, in constant time.
    pub fn verify_bind_tag(&self, emoji: &[u8; 7], key_package_ref: &[u8], tag: &[u8]) -> bool {
        let peer = match self.role {
            Role::Source => Role::Target,
            Role::Target => Role::Source,
        };
        self.keys.verify_bind_tag(peer, emoji, key_package_ref, tag)
    }

    /// 6.7 step 4: sends this side's tag and waits for the peer's. True when both sides hold the same seven emoji for
    /// the same KeyPackage; false when the peer's tag differs, and then the link ends (spike #474: no step 5).
    pub async fn compare(
        &mut self,
        emoji: &[u8; 7],
        key_package_ref: &[u8],
    ) -> Result<bool, FlowError> {
        let own = self.bind_tag(emoji, key_package_ref);
        self.send(&Frame::LinkCheck(own)).await?;
        let Frame::LinkCheck(theirs) = self.expect(MessageType::S4).await? else {
            return Err(FlowError::Unexpected);
        };
        Ok(self.verify_bind_tag(emoji, key_package_ref, &theirs))
    }

    /// Ends the channel: closes the relays and erases the keys.
    pub async fn close(self) {
        self.session.close().await;
    }
}

// ----- The Target -----

/// The Target shows a code: it listens before the code is shown.
pub struct Showing<R: Relays> {
    session: Session<R>,
    watch: Watch,
}

impl<R: Relays> fmt::Debug for Showing<R> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Showing { .. }")
    }
}

impl<R: Relays> Showing<R> {
    /// Listens on the code's rid and the session's key, and returns once a relay has both live: then show the code. It
    /// lives two minutes (6.8).
    pub async fn open(relays: R, shown: ShownCode, purpose: Purpose) -> Result<Self, FlowError> {
        let session = Session::show(relays, Role::Target, shown.rid(), limits::QR_LIFETIME).await?;
        Ok(Self {
            session,
            watch: Watch {
                shown,
                purpose,
                wrong: WrongTags::default(),
                answers: Answers::default(),
            },
        })
    }

    /// The code's text, for the screen. Secret: never log it.
    pub fn text(&self) -> Zeroizing<String> {
        self.watch.shown.text()
    }

    /// When the code stops being answered and a new one is due.
    pub fn deadline(&self) -> limits::Deadline {
        self.session.deadline()
    }

    /// Waits for the Source's A1, answers A2 and the greeting: S1 to ask for the key, S6 for a join. `Timeout` when the
    /// code's two minutes ran out: show a new one. From here the Source has ten minutes to approve (6.8).
    pub async fn answered(
        mut self,
        greeting: impl Into<Greeting>,
    ) -> Result<Channel<R>, FlowError> {
        let greeting = greeting.into();
        let keys = loop {
            let received = match self.session.recv().await {
                Ok(received) => received,
                Err(error) => {
                    self.session.close().await;
                    return Err(error.into());
                }
            };
            if !matches!(received.address, Address::Rid(_)) {
                continue;
            }
            match self.watch.opening(&received) {
                Ok(Some(keys)) => {
                    self.session.set_peer(received.from);
                    break keys;
                }
                Ok(None) => continue,
                Err(error) => {
                    self.session.close().await;
                    return Err(error);
                }
            }
        };
        self.session.establish(&keys);
        self.session.extend(limits::APPROVAL);
        let mut channel = Channel {
            session: self.session,
            keys,
            role: Role::Target,
            watch: Some(Openings::A(self.watch)),
        };
        let tag_t = channel.keys.tag_t();
        let sent = async {
            channel.session.send(MessageType::A2, &tag_t).await?;
            channel.send(&greeting.frame()).await
        };
        if let Err(error) = sent.await {
            channel.close().await;
            return Err(error);
        }
        Ok(channel)
    }

    pub async fn close(self) {
        self.session.close().await;
    }
}

impl<R: Relays> Channel<R> {
    /// On the Target: waits for S2, the account and its key, until the approval's ten minutes run out. A key that is not
    /// the named account's is refused here, and the Source is told.
    pub async fn identity(&mut self) -> Result<Identity, FlowError> {
        let Frame::Identity(identity) = self.expect(MessageType::S2).await? else {
            return Err(FlowError::Unexpected);
        };
        if identity.verify().is_err() {
            return Err(FlowError::BadIdentity);
        }
        Ok(identity)
    }

    /// On the Target of a join, after S6: waits thirty seconds for S8, which says the Source knows joins and the profile
    /// is its own (`OldPeer` without it), then for S7 until the approval's ten minutes run out. A go that names another
    /// profile than `account_pubkey` is refused as `BadIdentity`.
    pub async fn go_ahead(&mut self, account_pubkey: &[u8; 32]) -> Result<Go, FlowError> {
        match tokio::time::timeout(limits::HANDSHAKE, self.next()).await {
            Ok(Ok(Frame::JoinHeard)) => {}
            Ok(Ok(_)) => return Err(FlowError::Unexpected),
            Ok(Err(error)) => return Err(error),
            Err(_) => return Err(FlowError::OldPeer),
        }
        let Frame::Go(go) = self.expect(MessageType::S7).await? else {
            return Err(FlowError::Unexpected);
        };
        if go.account_pubkey != *account_pubkey {
            return Err(FlowError::BadIdentity);
        }
        Ok(go)
    }
}

/// The Source after the handshake: waits for S1 or S6, then gives the approval its ten minutes. Another frame ends it.
pub(super) async fn greeted<R: Relays>(
    mut channel: Channel<R>,
) -> Result<(Channel<R>, Greeting), FlowError> {
    match channel.next().await.map(Greeting::of) {
        Ok(Some(greeting)) => {
            channel.extend(limits::APPROVAL);
            Ok((channel, greeting))
        }
        Ok(None) => {
            channel.abort(AbortReason::Failed).await;
            Err(FlowError::Unexpected)
        }
        Err(error) => {
            channel.close().await;
            Err(error)
        }
    }
}

// ----- The Source -----

/// The Source scanned a code: it sends A1, waits ten seconds for A2, then thirty for S1 or S6. Answers the channel and
/// the Target's greeting, for the approval screen. `NoAnswer` when nothing came in time: open the camera again.
pub async fn scan<R: Relays>(
    relays: R,
    code: &QrCode,
    purpose: Purpose,
) -> Result<(Channel<R>, Greeting), FlowError> {
    let mut session = Session::scan(relays, Role::Source, code.rid(), limits::ANSWER_WAIT).await?;
    let ephemeral = EphemeralKey::generate();
    let nonce = super::random::<16>();
    let transcript = Transcript::scan(
        purpose,
        code.rid(),
        &code.shower_pub,
        &ephemeral.public(),
        &nonce,
        &session.nostr_public_key().to_bytes(),
    );
    let keys = match SessionKeys::derive(&ephemeral, &code.shower_pub, code.qr_secret(), transcript)
    {
        Ok(keys) => keys,
        Err(_) => {
            session.close().await;
            return Err(FlowError::BadCode);
        }
    };
    let body = a1_body(&ephemeral.public(), &nonce, &keys.tag_s());
    drop(ephemeral);
    let answered = async {
        session.send(MessageType::A1, &body).await?;
        loop {
            let received = match session.recv().await {
                Err(SessionError::Timeout) => return Err(FlowError::NoAnswer),
                other => other?,
            };
            if received.message.kind == MessageType::A2
                && keys.verify_tag(Role::Target, &received.message.body)
            {
                return Ok(received.from);
            }
        }
    };
    let peer = match answered.await {
        Ok(peer) => peer,
        Err(error) => {
            session.close().await;
            return Err(error);
        }
    };
    session.set_peer(peer);
    session.establish(&keys);
    session.extend(limits::HANDSHAKE);
    greeted(Channel {
        session,
        keys,
        role: Role::Source,
        watch: None,
    })
    .await
}

impl<R: Relays> Channel<R> {
    /// On the Source, after the user's approval: sends S2 and waits for S3, until the approval's ten minutes run out.
    /// The frame's copy of the key is erased when this returns.
    pub async fn release(&mut self, identity: Identity) -> Result<(), FlowError> {
        let frame = Frame::Identity(identity);
        self.send(&frame).await?;
        drop(frame);
        // Flow B: a second B1 ends the session only before S2 (6.3); the key has gone now.
        if matches!(self.watch, Some(Openings::B(_))) {
            self.watch = None;
        }
        self.expect(MessageType::S3).await.map(|_| ())
    }

    /// On the Source of a join: S8 at once, when S6 named this profile, before the user is asked.
    pub async fn heard(&mut self) -> Result<(), FlowError> {
        self.send(&Frame::JoinHeard).await
    }

    /// On the Source of a join, after the user's approval: S7, in place of S2. No key. From here a second B1 no longer
    /// ends a flow B session, as after S2.
    pub async fn send_go(&mut self, go: Go) -> Result<(), FlowError> {
        self.send(&Frame::Go(go)).await?;
        if matches!(self.watch, Some(Openings::B(_))) {
            self.watch = None;
        }
        Ok(())
    }
}
