// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: built from docs/device-linking-protocol.md section 6.1 ("QR content, both flows").
//! The QR code of both flows: `PCL1:` and the base32 of `flags (1) ‖ shower_pub (32) ‖ qr_secret (16) ‖ relay hints`.
//!
//! Plain text, not a link, so the system camera and other apps do nothing with it. The base32 is RFC 4648's alphabet,
//! upper case and without padding, so the whole text fits a QR code's alphanumeric mode. Each relay hint is
//! `length (1) ‖ address (UTF-8)`, at most two of them.

use std::fmt;

use data_encoding::BASE32_NOPAD;
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use super::{Role, label};

/// What every code begins with.
pub const PREFIX: &str = "PCL1:";

/// Flag bit 0: the role of the device that shows the code.
const FLAG_SOURCE: u8 = 0b0000_0001;

/// At most this many relay hints (6.1).
pub const MAX_RELAY_HINTS: usize = 2;

/// The fixed part: flags, the public key and the secret.
const FIXED_LEN: usize = 1 + 32 + 16;

/// A session's id on the relays: the first 16 bytes of `SHA-256(label "rid" ‖ qr_secret)`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Rid(pub [u8; 16]);

impl Rid {
    pub fn of(qr_secret: &[u8; 16]) -> Self {
        let mut hash = Sha256::new();
        hash.update(label("rid"));
        hash.update(qr_secret);
        let digest = hash.finalize();
        let mut out = [0u8; 16];
        out.copy_from_slice(&digest[..16]);
        Self(out)
    }

    pub fn to_hex(self) -> String {
        hex::encode(self.0)
    }
}

/// Why a scanned text is not a code this device can use.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum QrError {
    /// It is not a linking code at all, such as a key's QR code or a web address.
    #[error("not a linking code")]
    NotACode,
    /// It begins like one but is damaged or of a later version.
    #[error("a damaged linking code")]
    Malformed,
    /// It was shown by a device of the scanner's own role: two new devices, or two old ones.
    #[error("a linking code of the same role")]
    SameRole,
}

/// A code, as shown or as scanned.
pub struct QrCode {
    /// The role of the device that shows it.
    pub shower: Role,
    /// That device's fresh X25519 public key: `Te_pub` in flow A, `Se_pub` in flow B.
    pub shower_pub: [u8; 32],
    qr_secret: Zeroizing<[u8; 16]>,
    /// Up to two relay addresses more than the app's defaults, each `wss://`.
    pub relay_hints: Vec<String>,
}

impl fmt::Debug for QrCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("QrCode { .. }")
    }
}

impl QrCode {
    /// A code with a fresh secret. The relay hints must pass `valid_hint`; more than two is a programming error.
    pub fn new(shower: Role, shower_pub: [u8; 32], relay_hints: Vec<String>) -> Self {
        Self::with_secret(shower, shower_pub, super::random(), relay_hints)
    }

    /// A code with a given secret: for test vectors.
    pub fn with_secret(
        shower: Role,
        shower_pub: [u8; 32],
        qr_secret: [u8; 16],
        relay_hints: Vec<String>,
    ) -> Self {
        assert!(relay_hints.len() <= MAX_RELAY_HINTS, "at most two hints");
        assert!(relay_hints.iter().all(|hint| valid_hint(hint)), "wss hints");
        Self {
            shower,
            shower_pub,
            qr_secret: Zeroizing::new(qr_secret),
            relay_hints,
        }
    }

    pub fn qr_secret(&self) -> &[u8; 16] {
        &self.qr_secret
    }

    pub fn rid(&self) -> Rid {
        Rid::of(&self.qr_secret)
    }

    /// The text to put in the QR code. Secret: never log it.
    pub fn encode(&self) -> Zeroizing<String> {
        let mut bytes = Zeroizing::new(Vec::with_capacity(FIXED_LEN + 2 * 64));
        bytes.push(match self.shower {
            Role::Target => 0,
            Role::Source => FLAG_SOURCE,
        });
        bytes.extend_from_slice(&self.shower_pub);
        bytes.extend_from_slice(self.qr_secret.as_ref());
        for hint in &self.relay_hints {
            bytes.push(hint.len() as u8);
            bytes.extend_from_slice(hint.as_bytes());
        }
        let mut text = Zeroizing::new(String::from(PREFIX));
        text.push_str(&BASE32_NOPAD.encode(&bytes));
        text
    }

    /// Reads a scanned text. Surrounding white space is ignored; anything else that is not exactly a code is refused.
    pub fn parse(text: &str) -> Result<Self, QrError> {
        let body = text.trim().strip_prefix(PREFIX).ok_or(QrError::NotACode)?;
        let bytes = Zeroizing::new(
            BASE32_NOPAD
                .decode(body.as_bytes())
                .map_err(|_| QrError::Malformed)?,
        );
        if bytes.len() < FIXED_LEN {
            return Err(QrError::Malformed);
        }
        let shower = match bytes[0] {
            0 => Role::Target,
            FLAG_SOURCE => Role::Source,
            // Other bits are for later versions, which this one cannot read.
            _ => return Err(QrError::Malformed),
        };
        let mut shower_pub = [0u8; 32];
        shower_pub.copy_from_slice(&bytes[1..33]);
        let mut qr_secret = Zeroizing::new([0u8; 16]);
        qr_secret.copy_from_slice(&bytes[33..FIXED_LEN]);
        let mut relay_hints = Vec::new();
        let mut rest = &bytes[FIXED_LEN..];
        while let Some((&len, tail)) = rest.split_first() {
            if relay_hints.len() == MAX_RELAY_HINTS || len == 0 || tail.len() < len as usize {
                return Err(QrError::Malformed);
            }
            let (hint, tail) = tail.split_at(len as usize);
            let hint = std::str::from_utf8(hint).map_err(|_| QrError::Malformed)?;
            if !valid_hint(hint) {
                return Err(QrError::Malformed);
            }
            relay_hints.push(hint.to_owned());
            rest = tail;
        }
        Ok(Self {
            shower,
            shower_pub,
            qr_secret,
            relay_hints,
        })
    }

    /// Reads a code that a device of role `scanner` scanned: one of its own role is refused (6.1).
    pub fn parse_for(scanner: Role, text: &str) -> Result<Self, QrError> {
        let code = Self::parse(text)?;
        if code.shower == scanner {
            return Err(QrError::SameRole);
        }
        Ok(code)
    }
}

/// A relay hint is a `wss://` address with a host, short enough for its length byte. Whether the app may contact it is
/// decided where it is used, as for every relay address.
pub fn valid_hint(hint: &str) -> bool {
    if hint.is_empty() || hint.len() > u8::MAX as usize {
        return false;
    }
    match url::Url::parse(hint) {
        Ok(url) => url.scheme() == "wss" && url.host_str().is_some_and(|host| !host.is_empty()),
        Err(_) => false,
    }
}
