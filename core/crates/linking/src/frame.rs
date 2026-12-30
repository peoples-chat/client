// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: built from docs/device-linking-protocol.md section 6.5 ("Sealed frames and the key").
//! Sealed frames: ChaCha20-Poly1305 with the direction's key and a 96-bit counter nonce from zero, the associated data
//! `version ‖ type ‖ SHA-256(transcript)`, and every frame padded to 1024 bytes before it is sealed.
//!
//! The padded plaintext is `length (2, big endian) ‖ content ‖ zeros`; padding that is not zeros is refused. The nonce is
//! the counter as a 96-bit big-endian number. Each direction counts on its own; a receiver opens only the next number,
//! so a replayed, reordered or dropped frame fails and is ignored.
//!
//! The content of each frame is a fixed sequence of fields: strings are `length ‖ UTF-8`, with a one-byte length except
//! where noted; nothing may follow the last field.

use std::fmt;

use chacha20poly1305::{
    ChaCha20Poly1305, Key, Nonce,
    aead::{Aead, KeyInit, Payload},
};
use zeroize::Zeroizing;

use super::{Role, VERSION, schedule::SessionKeys, wire::MessageType};

/// The padded plaintext of every frame.
pub const PADDED_LEN: usize = 1024;
/// A sealed frame: the padded plaintext and Poly1305's tag.
pub const FRAME_LEN: usize = PADDED_LEN + 16;
/// The most a frame's content can be.
pub const MAX_CONTENT_LEN: usize = PADDED_LEN - 2;

/// At most this many relays in an Identity frame.
pub const MAX_RELAYS: usize = 10;
/// As MDK's limit on a device's name (docs/devices.md, `renameLinkedDevice`).
pub const MAX_DEVICE_NAME_BYTES: usize = 64;
/// An app version or a platform name.
pub const MAX_LABEL_BYTES: usize = 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum FrameError {
    /// It does not open: another key, another type, a replay, a reorder, or damage.
    #[error("a frame that does not open")]
    Open,
    /// It opens but its content is not what its type says.
    #[error("a frame with damaged content")]
    Content,
    /// The content would not fit the padding.
    #[error("a frame too large")]
    TooLarge,
    /// The counter has run out. Never in practice.
    #[error("too many frames")]
    Exhausted,
    /// Not a sealed type.
    #[error("not a sealed frame")]
    NotSealed,
}

/// One direction's state. Erased when dropped.
struct Direction {
    key: Zeroizing<[u8; 32]>,
    next: u64,
    transcript_hash: [u8; 32],
}

impl Direction {
    fn nonce(&self) -> Nonce {
        let mut nonce = [0u8; 12];
        nonce[4..].copy_from_slice(&self.next.to_be_bytes());
        nonce.into()
    }

    fn aad(&self, kind: MessageType) -> [u8; 34] {
        let mut aad = [0u8; 34];
        aad[0] = VERSION;
        aad[1] = kind as u8;
        aad[2..].copy_from_slice(&self.transcript_hash);
        aad
    }

    fn advance(&mut self) -> Result<(), FrameError> {
        self.next = self.next.checked_add(1).ok_or(FrameError::Exhausted)?;
        Ok(())
    }
}

/// Seals this side's frames.
pub struct Sealer(Direction);
/// Opens the peer's frames.
pub struct Opener(Direction);

impl fmt::Debug for Sealer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Sealer { .. }")
    }
}

impl fmt::Debug for Opener {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Opener { .. }")
    }
}

/// The two directions of a session for the side `own`: the Source seals with `seal_s2t`, the Target with `seal_t2s`.
pub fn channel(keys: &SessionKeys, own: Role) -> (Sealer, Opener) {
    let hash = keys.transcript().hash();
    let direction = |key: &Zeroizing<[u8; 32]>| Direction {
        key: key.clone(),
        next: 0,
        transcript_hash: hash,
    };
    match own {
        Role::Source => (
            Sealer(direction(&keys.seal_s2t)),
            Opener(direction(&keys.seal_t2s)),
        ),
        Role::Target => (
            Sealer(direction(&keys.seal_t2s)),
            Opener(direction(&keys.seal_s2t)),
        ),
    }
}

impl Sealer {
    /// Seals a frame's content. Answers exactly `FRAME_LEN` bytes.
    pub fn seal(&mut self, kind: MessageType, content: &[u8]) -> Result<Vec<u8>, FrameError> {
        if !kind.is_sealed() {
            return Err(FrameError::NotSealed);
        }
        if content.len() > MAX_CONTENT_LEN {
            return Err(FrameError::TooLarge);
        }
        let mut padded = Zeroizing::new(vec![0u8; PADDED_LEN]);
        padded[..2].copy_from_slice(&(content.len() as u16).to_be_bytes());
        padded[2..2 + content.len()].copy_from_slice(content);
        let cipher = ChaCha20Poly1305::new(Key::from_slice(self.0.key.as_ref()));
        let aad = self.0.aad(kind);
        let sealed = cipher
            .encrypt(
                &self.0.nonce(),
                Payload {
                    msg: &padded,
                    aad: &aad,
                },
            )
            .map_err(|_| FrameError::TooLarge)?;
        self.0.advance()?;
        Ok(sealed)
    }

    /// Seals a frame.
    pub fn seal_frame(&mut self, frame: &Frame) -> Result<Vec<u8>, FrameError> {
        let content = frame.encode()?;
        self.seal(frame.kind(), &content)
    }
}

impl Opener {
    /// Opens the next frame of the peer. A frame that does not open leaves the counter where it was.
    pub fn open(
        &mut self,
        kind: MessageType,
        sealed: &[u8],
    ) -> Result<Zeroizing<Vec<u8>>, FrameError> {
        if !kind.is_sealed() {
            return Err(FrameError::NotSealed);
        }
        if sealed.len() != FRAME_LEN {
            return Err(FrameError::Open);
        }
        let cipher = ChaCha20Poly1305::new(Key::from_slice(self.0.key.as_ref()));
        let aad = self.0.aad(kind);
        let padded = Zeroizing::new(
            cipher
                .decrypt(
                    &self.0.nonce(),
                    Payload {
                        msg: sealed,
                        aad: &aad,
                    },
                )
                .map_err(|_| FrameError::Open)?,
        );
        // Authentic from here on: the counter moves even when the content is refused, so it cannot be replayed.
        self.0.advance()?;
        let len = u16::from_be_bytes([padded[0], padded[1]]) as usize;
        if len > MAX_CONTENT_LEN || padded[2 + len..].iter().any(|byte| *byte != 0) {
            return Err(FrameError::Content);
        }
        Ok(Zeroizing::new(padded[2..2 + len].to_vec()))
    }

    /// Opens and reads the next frame.
    pub fn open_frame(&mut self, kind: MessageType, sealed: &[u8]) -> Result<Frame, FrameError> {
        let content = self.open(kind, sealed)?;
        Frame::decode(kind, &content)
    }
}

/// S1: what the Target says of itself. All display-only claims.
#[derive(Clone, PartialEq, Eq)]
pub struct Hello {
    pub app_version: String,
    pub platform: String,
    /// Suggested; proves nothing.
    pub device_name: String,
}

/// S6: what a Target that already signed in with the profile's key says of itself (a join, spike #474): S1's claims and
/// the profile it is signed in to. It asks for no key.
#[derive(Clone, PartialEq, Eq)]
pub struct Join {
    pub hello: Hello,
    /// The x-only public key of the profile the Target is signed in to.
    pub account_pubkey: [u8; 32],
}

/// S7: the Source's go in a join, after its user approved. Nothing secret: the profile's public key, which the Target
/// has, and the Source's device slot, which its published KeyPackage shows.
#[derive(Clone, PartialEq, Eq)]
pub struct Go {
    pub account_pubkey: [u8; 32],
    /// The Source's device slot, as hex; empty when it has none.
    pub source_slot: String,
}

/// What the Target opens a session with: S1 asks for the key, S6 for a join.
#[derive(Clone, PartialEq, Eq)]
pub enum Greeting {
    Key(Hello),
    Join(Join),
}

impl Greeting {
    /// The claims the Target makes about itself, the same in both.
    pub fn hello(&self) -> &Hello {
        match self {
            Self::Key(hello) => hello,
            Self::Join(join) => &join.hello,
        }
    }

    pub fn frame(&self) -> Frame {
        match self {
            Self::Key(hello) => Frame::Hello(hello.clone()),
            Self::Join(join) => Frame::Join(join.clone()),
        }
    }

    /// The greeting a frame is, if it is one.
    pub fn of(frame: Frame) -> Option<Self> {
        match frame {
            Frame::Hello(hello) => Some(Self::Key(hello)),
            Frame::Join(join) => Some(Self::Join(join)),
            _ => None,
        }
    }
}

impl From<&Hello> for Greeting {
    fn from(hello: &Hello) -> Self {
        Self::Key(hello.clone())
    }
}

impl From<&Greeting> for Greeting {
    fn from(greeting: &Greeting) -> Self {
        greeting.clone()
    }
}

impl fmt::Debug for Join {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Join { .. }")
    }
}

impl fmt::Debug for Go {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Go { .. }")
    }
}

impl fmt::Debug for Greeting {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Key(_) => f.write_str("Greeting::Key { .. }"),
            Self::Join(_) => f.write_str("Greeting::Join { .. }"),
        }
    }
}

/// S2: the account, with its key. Erased when dropped.
#[derive(Clone, PartialEq, Eq)]
pub struct Identity {
    pub account_pubkey: [u8; 32],
    pub secret: Zeroizing<[u8; 32]>,
    pub relays: Vec<String>,
    pub display_name: String,
    /// The picture's address; a two-byte length.
    pub picture: String,
    /// The Source's device slot, as hex; empty when it has none.
    pub source_slot: String,
}

impl fmt::Debug for Hello {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Hello { .. }")
    }
}

impl fmt::Debug for Identity {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Identity { .. }")
    }
}

/// Why an Identity cannot be installed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum IdentityError {
    #[error("not a key")]
    NotAKey,
    #[error("the key is not the named account's")]
    Mismatch,
}

impl Identity {
    /// Derives the public key from the secret and checks it is the one named (6.5, before S3).
    pub fn verify(&self) -> Result<(), IdentityError> {
        let secret = nostr::prelude::SecretKey::from_slice(&self.secret[..])
            .map_err(|_| IdentityError::NotAKey)?;
        let keys = nostr::prelude::Keys::new(secret);
        if keys.public_key().to_bytes() != self.account_pubkey {
            return Err(IdentityError::Mismatch);
        }
        Ok(())
    }
}

/// S5's reason. Unknown codes are kept: an abort is an abort.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AbortReason {
    /// The user cancelled.
    Cancelled,
    /// A limit of 6.8 ran out.
    Timeout,
    /// The user picked another row or "None of these" (6.4).
    NotMatched,
    /// Two devices answered the same code.
    TwoAnswers,
    /// The user said "No, stop" to "Sign in as …?".
    Declined,
    /// The account signs with a remote signer and has no key to send.
    RemoteSigner,
    /// The key could not be installed, or anything else.
    Failed,
    /// A join: the Target is signed in to another profile than the one open on the Source.
    OtherProfile,
    /// A join: another device of the profile answered the Target's request first.
    AnsweredElsewhere,
    Other(u8),
}

impl AbortReason {
    fn code(self) -> u8 {
        match self {
            Self::Cancelled => 1,
            Self::Timeout => 2,
            Self::NotMatched => 3,
            Self::TwoAnswers => 4,
            Self::Declined => 5,
            Self::RemoteSigner => 6,
            Self::Failed => 7,
            Self::OtherProfile => 8,
            Self::AnsweredElsewhere => 9,
            Self::Other(code) => code,
        }
    }

    fn from_code(code: u8) -> Self {
        match code {
            1 => Self::Cancelled,
            2 => Self::Timeout,
            3 => Self::NotMatched,
            4 => Self::TwoAnswers,
            5 => Self::Declined,
            6 => Self::RemoteSigner,
            7 => Self::Failed,
            8 => Self::OtherProfile,
            9 => Self::AnsweredElsewhere,
            other => Self::Other(other),
        }
    }
}

/// The content of a sealed frame.
#[derive(Clone, PartialEq, Eq)]
pub enum Frame {
    Hello(Hello),
    Identity(Identity),
    Installed,
    /// The bind tag of 6.7 step 4.
    LinkCheck([u8; 32]),
    Abort(AbortReason),
    /// S6: a join's hello.
    Join(Join),
    /// S7: a join's go.
    Go(Go),
    /// S8: the Source read S6 and the profile is its own; its user is asked now. Sent at once, so that a Target can tell
    /// a Source that knows joins from an older one, which drops S6 unread and says nothing.
    JoinHeard,
}

impl fmt::Debug for Frame {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Frame {{ kind: {:?}, .. }}", self.kind())
    }
}

impl Frame {
    pub fn kind(&self) -> MessageType {
        match self {
            Self::Hello(_) => MessageType::S1,
            Self::Identity(_) => MessageType::S2,
            Self::Installed => MessageType::S3,
            Self::LinkCheck(_) => MessageType::S4,
            Self::Abort(_) => MessageType::S5,
            Self::Join(_) => MessageType::S6,
            Self::Go(_) => MessageType::S7,
            Self::JoinHeard => MessageType::S8,
        }
    }

    pub fn encode(&self) -> Result<Zeroizing<Vec<u8>>, FrameError> {
        // Room for the largest content, so the key is never left behind in a buffer that grew.
        let mut out = Writer(Zeroizing::new(Vec::with_capacity(PADDED_LEN)));
        match self {
            Self::Hello(hello) => {
                out.text(&hello.app_version, MAX_LABEL_BYTES)?;
                out.text(&hello.platform, MAX_LABEL_BYTES)?;
                out.text(&hello.device_name, MAX_DEVICE_NAME_BYTES)?;
            }
            Self::Identity(identity) => {
                out.0.extend_from_slice(&identity.account_pubkey);
                out.0.extend_from_slice(identity.secret.as_ref());
                if identity.relays.len() > MAX_RELAYS {
                    return Err(FrameError::TooLarge);
                }
                out.0.push(identity.relays.len() as u8);
                for relay in &identity.relays {
                    out.text(relay, u8::MAX as usize)?;
                }
                out.text(&identity.display_name, u8::MAX as usize)?;
                out.long_text(&identity.picture)?;
                out.text(&identity.source_slot, u8::MAX as usize)?;
            }
            Self::Installed => {}
            Self::LinkCheck(tag) => out.0.extend_from_slice(tag),
            Self::Abort(reason) => out.0.push(reason.code()),
            Self::Join(join) => {
                out.text(&join.hello.app_version, MAX_LABEL_BYTES)?;
                out.text(&join.hello.platform, MAX_LABEL_BYTES)?;
                out.text(&join.hello.device_name, MAX_DEVICE_NAME_BYTES)?;
                out.0.extend_from_slice(&join.account_pubkey);
            }
            Self::Go(go) => {
                out.0.extend_from_slice(&go.account_pubkey);
                out.text(&go.source_slot, u8::MAX as usize)?;
            }
            Self::JoinHeard => {}
        }
        if out.0.len() > MAX_CONTENT_LEN {
            return Err(FrameError::TooLarge);
        }
        Ok(out.0)
    }

    pub fn decode(kind: MessageType, content: &[u8]) -> Result<Self, FrameError> {
        let mut input = Reader(content);
        let frame = match kind {
            MessageType::S1 => Self::Hello(Hello {
                app_version: input.text(MAX_LABEL_BYTES)?,
                platform: input.text(MAX_LABEL_BYTES)?,
                device_name: input.text(MAX_DEVICE_NAME_BYTES)?,
            }),
            MessageType::S2 => {
                let account_pubkey = input.array::<32>()?;
                let mut secret = Zeroizing::new([0u8; 32]);
                secret.copy_from_slice(input.take(32)?);
                let count = input.take(1)?[0] as usize;
                if count > MAX_RELAYS {
                    return Err(FrameError::Content);
                }
                let mut relays = Vec::with_capacity(count);
                for _ in 0..count {
                    relays.push(input.text(u8::MAX as usize)?);
                }
                Self::Identity(Identity {
                    account_pubkey,
                    secret,
                    relays,
                    display_name: input.text(u8::MAX as usize)?,
                    picture: input.long_text()?,
                    source_slot: input.text(u8::MAX as usize)?,
                })
            }
            MessageType::S3 => Self::Installed,
            MessageType::S4 => Self::LinkCheck(input.array::<32>()?),
            MessageType::S5 => Self::Abort(AbortReason::from_code(input.take(1)?[0])),
            MessageType::S6 => Self::Join(Join {
                hello: Hello {
                    app_version: input.text(MAX_LABEL_BYTES)?,
                    platform: input.text(MAX_LABEL_BYTES)?,
                    device_name: input.text(MAX_DEVICE_NAME_BYTES)?,
                },
                account_pubkey: input.array::<32>()?,
            }),
            MessageType::S7 => Self::Go(Go {
                account_pubkey: input.array::<32>()?,
                source_slot: input.text(u8::MAX as usize)?,
            }),
            MessageType::S8 => Self::JoinHeard,
            _ => return Err(FrameError::NotSealed),
        };
        if !input.0.is_empty() {
            return Err(FrameError::Content);
        }
        Ok(frame)
    }
}

struct Writer(Zeroizing<Vec<u8>>);

impl Writer {
    fn text(&mut self, text: &str, max: usize) -> Result<(), FrameError> {
        if text.len() > max || self.0.len() + 1 + text.len() > PADDED_LEN {
            return Err(FrameError::TooLarge);
        }
        self.0.push(text.len() as u8);
        self.0.extend_from_slice(text.as_bytes());
        Ok(())
    }

    fn long_text(&mut self, text: &str) -> Result<(), FrameError> {
        if self.0.len() + 2 + text.len() > PADDED_LEN {
            return Err(FrameError::TooLarge);
        }
        self.0.extend_from_slice(&(text.len() as u16).to_be_bytes());
        self.0.extend_from_slice(text.as_bytes());
        Ok(())
    }
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, len: usize) -> Result<&'a [u8], FrameError> {
        if self.0.len() < len {
            return Err(FrameError::Content);
        }
        let (head, tail) = self.0.split_at(len);
        self.0 = tail;
        Ok(head)
    }

    fn array<const N: usize>(&mut self) -> Result<[u8; N], FrameError> {
        let mut out = [0u8; N];
        out.copy_from_slice(self.take(N)?);
        Ok(out)
    }

    fn utf8(bytes: &[u8]) -> Result<String, FrameError> {
        std::str::from_utf8(bytes)
            .map(str::to_owned)
            .map_err(|_| FrameError::Content)
    }

    fn text(&mut self, max: usize) -> Result<String, FrameError> {
        let len = self.take(1)?[0] as usize;
        if len > max {
            return Err(FrameError::Content);
        }
        Self::utf8(self.take(len)?)
    }

    fn long_text(&mut self) -> Result<String, FrameError> {
        let len = u16::from_be_bytes(self.array::<2>()?) as usize;
        Self::utf8(self.take(len)?)
    }
}
