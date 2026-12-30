// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: built from docs/device-linking-protocol.md sections 6.1 ("Transport"), 6.2, 6.3, 6.5 and 6.9.
//! What goes on the relays: one ephemeral kind, signed with a throwaway key per session, with the tags `x` (the rid, on
//! the first message of a session), `p` (the peer's throwaway key, after that) and `expiration` on all, and nothing else.
//! The content is the base64 of `version (1) ‖ type (1) ‖ body`, and every type has one fixed body length, so the relays
//! see the same sizes for every session (6.9).

use std::fmt;

use base64::{Engine, engine::general_purpose::STANDARD};
use nostr::prelude::{
    Event, EventBuilder, FinalizeEvent, Keys, Kind, PublicKey, SingleLetterTag, Tag, Timestamp,
};

use super::{KIND, VERSION, frame::FRAME_LEN, qr::Rid};

/// The message types. The document names them; their numbers are this implementation's (see the document's 6.1).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum MessageType {
    /// Flow A: `Se_pub ‖ source_nonce ‖ tag_s`.
    A1 = 0x01,
    /// Flow A: `tag_t`.
    A2 = 0x02,
    /// Flow B: `commitment ‖ knock_tag`.
    B1 = 0x11,
    /// Flow B: `source_nonce`.
    B2 = 0x12,
    /// Flow B: `Te_pub`.
    B3 = 0x13,
    /// Flow B: `tag_s`.
    B4 = 0x14,
    /// Flow B: `tag_t`.
    B5 = 0x15,
    /// Sealed: Hello.
    S1 = 0x21,
    /// Sealed: Identity, with the key.
    S2 = 0x22,
    /// Sealed: Installed.
    S3 = 0x23,
    /// Sealed: Link check.
    S4 = 0x24,
    /// Sealed: Abort.
    S5 = 0x25,
    /// Sealed: Join, the hello of a Target that already has the key (spike #474).
    S6 = 0x26,
    /// Sealed: Go, the Source's approval of a join.
    S7 = 0x27,
    /// Sealed: Join heard.
    S8 = 0x28,
}

impl MessageType {
    pub const ALL: [Self; 15] = [
        Self::A1,
        Self::A2,
        Self::B1,
        Self::B2,
        Self::B3,
        Self::B4,
        Self::B5,
        Self::S1,
        Self::S2,
        Self::S3,
        Self::S4,
        Self::S5,
        Self::S6,
        Self::S7,
        Self::S8,
    ];

    pub fn from_byte(byte: u8) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| *kind as u8 == byte)
    }

    /// The one length a body of this type has.
    pub fn body_len(self) -> usize {
        match self {
            Self::A1 => 32 + 16 + 32,
            Self::A2 | Self::B3 | Self::B4 | Self::B5 => 32,
            Self::B1 => 32 + 32,
            Self::B2 => 16,
            Self::S1
            | Self::S2
            | Self::S3
            | Self::S4
            | Self::S5
            | Self::S6
            | Self::S7
            | Self::S8 => FRAME_LEN,
        }
    }

    /// A sealed frame (6.5).
    pub fn is_sealed(self) -> bool {
        (self as u8) & 0xf0 == 0x20
    }
}

/// Why a received event is not a message of this session. Such events are dropped, never answered.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum WireError {
    #[error("another kind")]
    Kind,
    #[error("a bad signature")]
    Signature,
    #[error("tags other than the protocol's")]
    Tags,
    #[error("addressed to another session")]
    Address,
    #[error("expired")]
    Expired,
    #[error("content that is not a message")]
    Content,
    #[error("another version")]
    Version,
    #[error("an unknown type")]
    Type,
    #[error("a body of the wrong length")]
    Length,
}

/// How an event is addressed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Address {
    /// The first message of a session, to the device that showed the code.
    Rid(Rid),
    /// Every later message, to the peer's throwaway key.
    Peer(PublicKey),
}

/// A message of a session, as received. The body is not secret by itself, but a frame's is ciphertext of the key, so it
/// is never shown.
#[derive(Clone, PartialEq, Eq)]
pub struct Message {
    pub kind: MessageType,
    pub body: Vec<u8>,
}

impl fmt::Debug for Message {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Message {{ kind: {:?}, .. }}", self.kind)
    }
}

/// The content of an event: base64 of `version ‖ type ‖ body`. Panics on a body of the wrong length, which is a
/// programming error.
pub fn encode_content(kind: MessageType, body: &[u8]) -> String {
    assert_eq!(body.len(), kind.body_len(), "a body of {kind:?}");
    let mut bytes = Vec::with_capacity(2 + body.len());
    bytes.push(VERSION);
    bytes.push(kind as u8);
    bytes.extend_from_slice(body);
    STANDARD.encode(bytes)
}

/// The longest content of any message, in base64.
fn max_content_len() -> usize {
    (2 + FRAME_LEN).div_ceil(3) * 4
}

pub fn decode_content(content: &str) -> Result<Message, WireError> {
    if content.len() > max_content_len() {
        return Err(WireError::Content);
    }
    let bytes = STANDARD
        .decode(content.as_bytes())
        .map_err(|_| WireError::Content)?;
    let [version, kind, body @ ..] = bytes.as_slice() else {
        return Err(WireError::Content);
    };
    if *version != VERSION {
        return Err(WireError::Version);
    }
    let kind = MessageType::from_byte(*kind).ok_or(WireError::Type)?;
    if body.len() != kind.body_len() {
        return Err(WireError::Length);
    }
    Ok(Message {
        kind,
        body: body.to_vec(),
    })
}

/// The tag that carries the rid.
pub(super) fn x_tag() -> SingleLetterTag {
    SingleLetterTag::from_char('x').expect("a letter")
}

/// A signed event of the protocol, with exactly its three kinds of tag.
pub fn build_event(
    keys: &Keys,
    address: Address,
    kind: MessageType,
    body: &[u8],
    expires_at: Timestamp,
) -> Event {
    let address = match address {
        Address::Rid(rid) => Tag::parse(["x".to_owned(), rid.to_hex()]).expect("a tag"),
        Address::Peer(peer) => Tag::public_key(peer),
    };
    EventBuilder::new(Kind::Custom(KIND), encode_content(kind, body))
        .tags([address, Tag::expiration(expires_at)])
        .finalize(keys)
        .expect("a throwaway key signs")
}

/// Checks a received event: the kind, the signature, the tags (one address and one expiration, nothing else), that it
/// is addressed to `rid` or to `own`, that it has not expired, and the content. Answers the address it used.
pub fn accept(
    event: &Event,
    rid: Option<Rid>,
    own: &PublicKey,
    now: Timestamp,
) -> Result<(Address, Message), WireError> {
    if event.kind != Kind::Custom(KIND) {
        return Err(WireError::Kind);
    }
    event.verify().map_err(|_| WireError::Signature)?;
    let mut address = None;
    let mut expiration = None;
    for tag in event.tags.iter() {
        let values = tag.as_slice();
        match values {
            [name, value] if name == "x" && address.is_none() => {
                let rid = rid.ok_or(WireError::Address)?;
                if *value != rid.to_hex() {
                    return Err(WireError::Address);
                }
                address = Some(Address::Rid(rid));
            }
            [name, value] if name == "p" && address.is_none() => {
                if *value != own.to_hex() {
                    return Err(WireError::Address);
                }
                address = Some(Address::Peer(*own));
            }
            [name, value] if name == "expiration" && expiration.is_none() => {
                expiration = Some(value.parse::<u64>().map_err(|_| WireError::Tags)?);
            }
            _ => return Err(WireError::Tags),
        }
    }
    let (Some(address), Some(expiration)) = (address, expiration) else {
        return Err(WireError::Tags);
    };
    if expiration < now.as_secs() {
        return Err(WireError::Expired);
    }
    Ok((address, decode_content(&event.content)?))
}
