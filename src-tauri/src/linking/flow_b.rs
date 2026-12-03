// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no keyless linking. Built from docs/device-linking-protocol.md sections 6.3 (flow
// B), 6.4 (the rows), 6.5 and 6.8; the commit-and-reveal order follows MDK v0.19.0's crates/marmot-pairing/src/sas.rs, and
// the emoji are read as its crates/marmot-pairing/src/code.rs reads them.
//! Flow B: the old device (Source) shows a code, the new device (Target) scans it.
//!
//! | # | From | Body |
//! | --- | --- | --- |
//! | B1 | Target | `commitment ‖ knock_tag` |
//! | B2 | Source | `source_nonce` |
//! | B3 | Target | `Te_pub` |
//! | B4 | Source | `tag_s` |
//! | B5 | Target | `tag_t` |
//!
//! Then the Target sends S1 Hello and shows its three emoji; the Source shows three rows, its own emoji and two decoys,
//! and the user taps the row the new device shows. Only the right row goes on to the approval and S2; from there the
//! frames are flow A's.
//!
//! The Source ignores a B1 with a wrong knock tag until the eighth, which ends the session. The first valid B1 uses the
//! code up; a valid B1 from a second one-time key at any time before S2 ends the session ("two answers").

use nostr::prelude::PublicKey;
use zeroize::Zeroizing;

use super::{
    Purpose, Role,
    flow_a::{Channel, FlowError, Openings, ShownCode},
    frame::{Frame, Hello},
    limits::{self, Answers, Deadline, Verdict, WrongTags},
    qr::QrCode,
    schedule::{self, EphemeralKey, SessionKeys, Transcript},
    session::{Received, Relays, Session, SessionError},
    wire::{Address, MessageType},
};

/// B1's body: `commitment ‖ knock_tag`.
pub fn b1_body(commitment: &[u8; 32], knock_tag: &[u8; 32]) -> Vec<u8> {
    let mut body = Vec::with_capacity(MessageType::B1.body_len());
    body.extend_from_slice(commitment);
    body.extend_from_slice(knock_tag);
    body
}

/// The Source's watch over B1s to its code, until it sends S2: wrong knock tags are counted, and a valid B1 from a
/// second one-time key ends the session.
pub(super) struct Knocks {
    knock_key: Zeroizing<[u8; 32]>,
    wrong: WrongTags,
    answers: Answers<PublicKey>,
}

impl Knocks {
    fn new(qr_secret: &[u8; 16]) -> Self {
        Self {
            knock_key: schedule::knock_key(qr_secret),
            wrong: WrongTags::default(),
            answers: Answers::default(),
        }
    }

    /// Checks a first message. `Ok(Some(commitment))` for the B1 that uses the code up, `Ok(None)` for one to ignore
    /// (another type, a wrong tag before the eighth, the same sender again).
    pub(super) fn opening(&mut self, received: &Received) -> Result<Option<[u8; 32]>, FlowError> {
        if received.message.kind != MessageType::B1 {
            return Ok(None);
        }
        let body = &received.message.body;
        let commitment: [u8; 32] = body[..32].try_into().expect("B1 has its length");
        if !schedule::verify_knock_tag(
            &self.knock_key,
            &commitment,
            &received.from.to_bytes(),
            &body[32..],
        ) {
            return match self.wrong.wrong() {
                Verdict::Continue => Ok(None),
                Verdict::End => Err(FlowError::WrongTags),
            };
        }
        let first = !self.answers.answered();
        match self.answers.valid(received.from) {
            Verdict::End => Err(FlowError::TwoAnswers),
            Verdict::Continue => Ok(first.then_some(commitment)),
        }
    }
}

// ----- The Source -----

/// The Source shows a code: it listens before the code is shown.
pub struct ShowingSource<R: Relays> {
    session: Session<R>,
    shown: ShownCode,
    purpose: Purpose,
    knocks: Knocks,
}

impl<R: Relays> std::fmt::Debug for ShowingSource<R> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ShowingSource { .. }")
    }
}

impl<R: Relays> ShowingSource<R> {
    /// Listens on the code's rid and the session's key, and returns once a relay has both live: then show the code. It
    /// lives two minutes (6.8). `shown` must be a Source's code (`ShownCode::source`).
    pub async fn open(relays: R, shown: ShownCode, purpose: Purpose) -> Result<Self, FlowError> {
        assert_eq!(shown.code.shower, Role::Source, "a Source's code");
        let session = Session::show(relays, Role::Source, shown.rid(), limits::QR_LIFETIME).await?;
        let knocks = Knocks::new(shown.code.qr_secret());
        Ok(Self {
            session,
            shown,
            purpose,
            knocks,
        })
    }

    /// The code's text, for the screen. Secret: never log it.
    pub fn text(&self) -> Zeroizing<String> {
        self.shown.text()
    }

    /// When the code stops being answered and a new one is due.
    pub fn deadline(&self) -> Deadline {
        self.session.deadline()
    }

    /// Waits for the first valid B1. From then the code is used up, whatever happens next: take it off the screen. The
    /// devices have thirty seconds for B1 to B5 (6.8). `Timeout` when the code's two minutes ran out: show a new one.
    pub async fn knocked(mut self) -> Result<Knocked<R>, FlowError> {
        loop {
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
            match self.knocks.opening(&received) {
                Ok(Some(commitment)) => {
                    self.session.set_peer(received.from);
                    self.session.end_at(Deadline::after(limits::HANDSHAKE));
                    return Ok(Knocked {
                        session: self.session,
                        shown: self.shown,
                        purpose: self.purpose,
                        knocks: self.knocks,
                        commitment,
                        target_nostr: received.from,
                    });
                }
                Ok(None) => continue,
                Err(error) => {
                    self.session.close().await;
                    return Err(error);
                }
            }
        }
    }

    pub async fn close(self) {
        self.session.close().await;
    }
}

/// The code was used up by a valid B1; the handshake follows.
pub struct Knocked<R: Relays> {
    session: Session<R>,
    shown: ShownCode,
    purpose: Purpose,
    knocks: Knocks,
    commitment: [u8; 32],
    target_nostr: PublicKey,
}

impl<R: Relays> std::fmt::Debug for Knocked<R> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Knocked { .. }")
    }
}

impl<R: Relays> Knocked<R> {
    /// B2 to B5 and the Target's Hello, within thirty seconds of B1. Answers the channel, the Hello and the three emoji
    /// the user must find among the rows (6.4). The nonce is chosen now, after B1 arrived; a B3 that does not match the
    /// commitment, or a B5 that does not verify, ends the session.
    pub async fn handshake(self) -> Result<(Channel<R>, Hello, [u8; 3]), FlowError> {
        let Self {
            mut session,
            shown,
            purpose,
            mut knocks,
            commitment,
            target_nostr,
        } = self;
        let nonce = super::random::<16>();
        let rid = shown.rid();
        let source_nostr = session.nostr_public_key().to_bytes();
        let handshake = async {
            session.send(MessageType::B2, &nonce).await?;
            let te_pub: [u8; 32] = loop {
                let received = session.recv().await?;
                if matches!(received.address, Address::Rid(_)) {
                    knocks.opening(&received)?;
                    continue;
                }
                if received.message.kind == MessageType::B3 {
                    break received.message.body[..]
                        .try_into()
                        .expect("B3 has its length");
                }
            };
            if schedule::commitment(&te_pub, rid, &target_nostr.to_bytes()) != commitment {
                return Err(FlowError::BadReveal);
            }
            let transcript = Transcript::shown(
                purpose,
                rid,
                &shown.code.shower_pub,
                &commitment,
                &nonce,
                &te_pub,
                &target_nostr.to_bytes(),
                &source_nostr,
            );
            let keys = SessionKeys::derive(&shown.key, &te_pub, shown.code.qr_secret(), transcript)
                .map_err(|_| FlowError::BadReveal)?;
            session.send(MessageType::B4, &keys.tag_s()).await?;
            loop {
                let received = session.recv().await?;
                if matches!(received.address, Address::Rid(_)) {
                    knocks.opening(&received)?;
                    continue;
                }
                if received.message.kind == MessageType::B5 {
                    if keys.verify_tag(Role::Target, &received.message.body) {
                        return Ok(keys);
                    }
                    return Err(FlowError::BadConfirmation);
                }
            }
        };
        let keys = match handshake.await {
            Ok(keys) => keys,
            Err(error) => {
                session.close().await;
                return Err(error);
            }
        };
        drop(shown);
        let check = schedule::check_emoji(&keys.check());
        session.establish(&keys);
        let mut channel = Channel {
            session,
            keys,
            role: Role::Source,
            watch: Some(Openings::B(knocks)),
        };
        match channel.expect(MessageType::S1).await {
            Ok(Frame::Hello(hello)) => {
                channel.extend(limits::APPROVAL);
                Ok((channel, hello, check))
            }
            Ok(_) => {
                channel.abort(super::frame::AbortReason::Failed).await;
                Err(FlowError::Unexpected)
            }
            Err(error) => {
                channel.close().await;
                Err(error)
            }
        }
    }

    pub async fn close(self) {
        self.session.close().await;
    }
}

/// The rows the Source offers (6.4): its own three emoji and two decoys, in random order. Answers the rows and where
/// the right one is. The decoys never repeat an emoji of the real row, and differ from each other.
pub fn rows(real: [u8; 3]) -> ([[u8; 3]; 3], usize) {
    let mut decoys: Vec<[u8; 3]> = Vec::with_capacity(2);
    while decoys.len() < 2 {
        let decoy = std::array::from_fn(|_| {
            loop {
                let number = super::random::<1>()[0] & 0x3f;
                if !real.contains(&number) {
                    break number;
                }
            }
        });
        if !decoys.contains(&decoy) {
            decoys.push(decoy);
        }
    }
    let right = loop {
        // 255 is the one value that would favour a row.
        let byte = super::random::<1>()[0];
        if byte < 255 {
            break usize::from(byte % 3);
        }
    };
    let mut decoys = decoys.into_iter();
    let rows = std::array::from_fn(|index| {
        if index == right {
            real
        } else {
            decoys.next().expect("two decoys")
        }
    });
    (rows, right)
}

// ----- The Target -----

/// The Target scanned a Source's code: it sends B1 and waits ten seconds for a B2, then answers B3 to each B2 and waits
/// for the B4 that proves its sender holds the scanned key, within thirty seconds of B1. Then it sends B5 and S1 with
/// `hello`. Answers the channel and the three emoji to show, which only now may be shown. `NoAnswer` when no B2 came in
/// time: open the camera again (section 7).
pub async fn scan<R: Relays>(
    relays: R,
    code: &QrCode,
    purpose: Purpose,
    hello: &Hello,
) -> Result<(Channel<R>, [u8; 3]), FlowError> {
    let te = EphemeralKey::generate();
    if !te.agrees_with(&code.shower_pub) {
        return Err(FlowError::BadCode);
    }
    let mut session = Session::scan(relays, Role::Target, code.rid(), limits::ANSWER_WAIT).await?;
    let te_pub = te.public();
    let own_nostr = session.nostr_public_key().to_bytes();
    let commitment = schedule::commitment(&te_pub, code.rid(), &own_nostr);
    let knock = schedule::knock_tag(
        &schedule::knock_key(code.qr_secret()),
        &commitment,
        &own_nostr,
    );
    let handshake_ends = Deadline::after(limits::HANDSHAKE);
    // Every one-time key that sent a B2, with the keys of a session with it. Only the Source can make a right B4.
    let mut candidates: Vec<(PublicKey, SessionKeys)> = Vec::new();
    let answered = async {
        session
            .send(MessageType::B1, &b1_body(&commitment, &knock))
            .await?;
        loop {
            let received = match session.recv().await {
                Err(SessionError::Timeout) if candidates.is_empty() => {
                    return Err(FlowError::NoAnswer);
                }
                other => other?,
            };
            let from = received.from;
            match received.message.kind {
                MessageType::B2
                    if candidates.len() < limits::B2_SENDERS
                        && !candidates.iter().any(|(key, _)| *key == from) =>
                {
                    if candidates.is_empty() {
                        session.end_at(handshake_ends);
                    }
                    let nonce: [u8; 16] = received.message.body[..]
                        .try_into()
                        .expect("B2 has its length");
                    let transcript = Transcript::shown(
                        purpose,
                        code.rid(),
                        &code.shower_pub,
                        &commitment,
                        &nonce,
                        &te_pub,
                        &own_nostr,
                        &from.to_bytes(),
                    );
                    let keys =
                        SessionKeys::derive(&te, &code.shower_pub, code.qr_secret(), transcript)
                            .map_err(|_| FlowError::BadCode)?;
                    session.send_to(from, MessageType::B3, &te_pub).await?;
                    candidates.push((from, keys));
                }
                MessageType::B4 => {
                    let proven = candidates.iter().position(|(key, keys)| {
                        *key == from && keys.verify_tag(Role::Source, &received.message.body)
                    });
                    if let Some(index) = proven {
                        return Ok(candidates.swap_remove(index));
                    }
                }
                _ => {}
            }
        }
    };
    let (peer, keys) = match answered.await {
        Ok(found) => found,
        Err(error) => {
            session.close().await;
            return Err(error);
        }
    };
    drop(candidates);
    drop(te);
    session.set_peer(peer);
    session.establish(&keys);
    let check = schedule::check_emoji(&keys.check());
    let tag_t = keys.tag_t();
    let mut channel = Channel {
        session,
        keys,
        role: Role::Target,
        watch: None,
    };
    let sent = async {
        channel.session.send(MessageType::B5, &tag_t).await?;
        channel.send(&Frame::Hello(hello.clone())).await
    };
    if let Err(error) = sent.await {
        channel.close().await;
        return Err(error);
    }
    channel.extend(limits::APPROVAL);
    Ok((channel, check))
}
