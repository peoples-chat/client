// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: built from docs/device-linking-protocol.md sections 6.1 ("Key schedule"), 6.2 and 6.3 (the
// transcripts) and 6.7 (the bind tag). HKDF and HMAC over SHA-256 as in MDK v0.19.0's crates/marmot-pairing/src/sas.rs.
//! The key schedule of both flows. Only the transcript differs between them.
//!
//! ```text
//! shared   = X25519(se, Te_pub) = X25519(te, Se_pub)        reject all-zero output
//! prk      = HKDF-Extract(salt = qr_secret, ikm = shared)
//! k_x      = HKDF-Expand(prk, label x ‖ SHA-256(transcript), 32)
//!            for x in: confirm_s, confirm_t, seal_s2t, seal_t2s, bind
//! tag_s    = HMAC-SHA256(k_confirm_s, transcript)
//! tag_t    = HMAC-SHA256(k_confirm_t, transcript)
//! ```

use std::fmt;

use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use x25519_dalek::{PublicKey, StaticSecret};
use zeroize::Zeroizing;

use super::{Purpose, Role, label, qr::Rid};

type HmacSha256 = Hmac<Sha256>;

/// A device's fresh X25519 key for one session (`se` or `te`). Erased when dropped.
pub struct EphemeralKey(StaticSecret);

impl fmt::Debug for EphemeralKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("EphemeralKey { .. }")
    }
}

impl EphemeralKey {
    pub fn generate() -> Self {
        let bytes = Zeroizing::new(super::random::<32>());
        Self(StaticSecret::from(*bytes))
    }

    /// A key from given bytes: for test vectors.
    pub fn from_bytes(bytes: [u8; 32]) -> Self {
        Self(StaticSecret::from(bytes))
    }

    pub fn public(&self) -> [u8; 32] {
        PublicKey::from(&self.0).to_bytes()
    }

    /// False for a peer key of low order, whose shared secret is all zeros (6.1).
    pub fn agrees_with(&self, peer_pub: &[u8; 32]) -> bool {
        self.0
            .diffie_hellman(&PublicKey::from(*peer_pub))
            .was_contributory()
    }
}

/// Why keys could not be made.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum ScheduleError {
    /// The peer's key is of low order, so the shared secret is all zeros (6.1).
    #[error("a peer key without a shared secret")]
    LowOrderKey,
}

/// What both sides hash and confirm. Its bytes are public; the keys come from the X25519 secret.
#[derive(Clone, PartialEq, Eq)]
pub struct Transcript(Vec<u8>);

impl fmt::Debug for Transcript {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Transcript { .. }")
    }
}

impl Transcript {
    /// Flow A (6.2): `purpose ‖ "scan" ‖ rid ‖ Te_pub ‖ Se_pub ‖ source_nonce ‖ source_nostr_pk`.
    ///
    /// Without the Target's one-time Nostr key: the Source sends `tag_s` in A1, to the rid, before it can know that key,
    /// which is not in the QR code (6.10, "Flow A's transcript").
    pub fn scan(
        purpose: Purpose,
        rid: Rid,
        te_pub: &[u8; 32],
        se_pub: &[u8; 32],
        source_nonce: &[u8; 16],
        source_nostr_pk: &[u8; 32],
    ) -> Self {
        let mut out = Vec::with_capacity(16 + 4 + 16 + 32 * 3 + 16);
        out.extend_from_slice(purpose.as_bytes());
        out.extend_from_slice(b"scan");
        out.extend_from_slice(&rid.0);
        out.extend_from_slice(te_pub);
        out.extend_from_slice(se_pub);
        out.extend_from_slice(source_nonce);
        out.extend_from_slice(source_nostr_pk);
        Self(out)
    }

    /// Flow B (6.3): `purpose ‖ "shown" ‖ rid ‖ Se_pub ‖ commitment ‖ source_nonce ‖ Te_pub ‖ target_nostr_pk ‖
    /// source_nostr_pk`.
    #[allow(clippy::too_many_arguments)]
    pub fn shown(
        purpose: Purpose,
        rid: Rid,
        se_pub: &[u8; 32],
        commitment: &[u8; 32],
        source_nonce: &[u8; 16],
        te_pub: &[u8; 32],
        target_nostr_pk: &[u8; 32],
        source_nostr_pk: &[u8; 32],
    ) -> Self {
        let mut out = Vec::with_capacity(16 + 5 + 16 + 32 * 5 + 16);
        out.extend_from_slice(purpose.as_bytes());
        out.extend_from_slice(b"shown");
        out.extend_from_slice(&rid.0);
        out.extend_from_slice(se_pub);
        out.extend_from_slice(commitment);
        out.extend_from_slice(source_nonce);
        out.extend_from_slice(te_pub);
        out.extend_from_slice(target_nostr_pk);
        out.extend_from_slice(source_nostr_pk);
        Self(out)
    }

    pub fn as_bytes(&self) -> &[u8] {
        &self.0
    }

    pub fn hash(&self) -> [u8; 32] {
        Sha256::digest(&self.0).into()
    }
}

/// The keys of one session. Erased when dropped.
pub struct SessionKeys {
    prk: Zeroizing<[u8; 32]>,
    transcript: Transcript,
    confirm_s: Zeroizing<[u8; 32]>,
    confirm_t: Zeroizing<[u8; 32]>,
    pub(super) seal_s2t: Zeroizing<[u8; 32]>,
    pub(super) seal_t2s: Zeroizing<[u8; 32]>,
    bind: Zeroizing<[u8; 32]>,
}

impl fmt::Debug for SessionKeys {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SessionKeys { .. }")
    }
}

impl SessionKeys {
    /// Both sides call this with their own secret and the peer's public key; the X25519 output is the same.
    pub fn derive(
        own: &EphemeralKey,
        peer_pub: &[u8; 32],
        qr_secret: &[u8; 16],
        transcript: Transcript,
    ) -> Result<Self, ScheduleError> {
        let shared = own.0.diffie_hellman(&PublicKey::from(*peer_pub));
        if !shared.was_contributory() {
            return Err(ScheduleError::LowOrderKey);
        }
        let (prk, _) = Hkdf::<Sha256>::extract(Some(qr_secret), shared.as_bytes());
        let mut prk_bytes = Zeroizing::new([0u8; 32]);
        prk_bytes.copy_from_slice(&prk);
        let mut prk = prk;
        zeroize::Zeroize::zeroize(prk.as_mut_slice());
        let hash = transcript.hash();
        let expand = |name: &str| expand::<32>(&prk_bytes, name, &hash);
        Ok(Self {
            confirm_s: expand("confirm_s"),
            confirm_t: expand("confirm_t"),
            seal_s2t: expand("seal_s2t"),
            seal_t2s: expand("seal_t2s"),
            bind: expand("bind"),
            prk: prk_bytes,
            transcript,
        })
    }

    pub fn transcript(&self) -> &Transcript {
        &self.transcript
    }

    /// The Source's confirmation, sent in A1 or B4.
    pub fn tag_s(&self) -> [u8; 32] {
        hmac(&self.confirm_s[..], &[self.transcript.as_bytes()])
    }

    /// The Target's confirmation, sent in A2 or B5.
    pub fn tag_t(&self) -> [u8; 32] {
        hmac(&self.confirm_t[..], &[self.transcript.as_bytes()])
    }

    /// Checks the peer's confirmation in constant time. `from` is the role that sent it.
    pub fn verify_tag(&self, from: Role, tag: &[u8]) -> bool {
        let key = match from {
            Role::Source => &self.confirm_s,
            Role::Target => &self.confirm_t,
        };
        verify(&key[..], &[self.transcript.as_bytes()], tag)
    }

    /// Flow B's three emoji (6.3): `HKDF-Expand(prk, label "check" ‖ SHA-256(transcript), 3)`. Use the first 18 bits.
    pub fn check(&self) -> [u8; 3] {
        *expand::<3>(&self.prk, "check", &self.transcript.hash())
    }

    /// The tag of 6.7 step 4: `HMAC-SHA256(k_bind, role ‖ MDK's seven emoji indexes ‖ the KeyPackage reference)`. The
    /// role is one byte, as in the QR code's flag: 0 Target, 1 Source.
    pub fn bind_tag(&self, from: Role, emoji: &[u8; 7], key_package_ref: &[u8]) -> [u8; 32] {
        hmac(
            &self.bind[..],
            &[&[role_byte(from)], emoji, key_package_ref],
        )
    }

    /// Checks the peer's bind tag in constant time.
    pub fn verify_bind_tag(
        &self,
        from: Role,
        emoji: &[u8; 7],
        key_package_ref: &[u8],
        tag: &[u8],
    ) -> bool {
        verify(
            &self.bind[..],
            &[&[role_byte(from)], emoji, key_package_ref],
            tag,
        )
    }
}

/// Flow B's knock key (6.3): `HKDF-SHA256(salt none, ikm = qr_secret, info = label "knock", 32)`. Only a device that saw
/// the code can make it.
pub fn knock_key(qr_secret: &[u8; 16]) -> Zeroizing<[u8; 32]> {
    let hkdf = Hkdf::<Sha256>::new(None, qr_secret);
    let mut out = Zeroizing::new([0u8; 32]);
    hkdf.expand(&label("knock"), out.as_mut())
        .expect("a short output");
    out
}

/// Flow B's commitment (6.3): `SHA-256(label "commit" ‖ Te_pub ‖ rid ‖ target_nostr_pk)`.
pub fn commitment(te_pub: &[u8; 32], rid: Rid, target_nostr_pk: &[u8; 32]) -> [u8; 32] {
    let mut hash = Sha256::new();
    hash.update(label("commit"));
    hash.update(te_pub);
    hash.update(rid.0);
    hash.update(target_nostr_pk);
    hash.finalize().into()
}

/// Flow B's knock tag (6.3): `HMAC-SHA256(knock_key, commitment ‖ target_nostr_pk)`.
pub fn knock_tag(
    knock_key: &[u8; 32],
    commitment: &[u8; 32],
    target_nostr_pk: &[u8; 32],
) -> [u8; 32] {
    hmac(knock_key, &[commitment, target_nostr_pk])
}

/// Checks a knock tag in constant time.
pub fn verify_knock_tag(
    knock_key: &[u8; 32],
    commitment: &[u8; 32],
    target_nostr_pk: &[u8; 32],
    tag: &[u8],
) -> bool {
    verify(knock_key, &[commitment, target_nostr_pk], tag)
}

/// The three emoji of flow B's check: its first 18 bits as three 6-bit numbers, most significant first, each an index
/// into Matrix's table of 64, as MDK's `SasCode::emoji_numbers` reads its 42.
pub fn check_emoji(check: &[u8; 3]) -> [u8; 3] {
    let bits = (u32::from(check[0]) << 16) | (u32::from(check[1]) << 8) | u32::from(check[2]);
    std::array::from_fn(|index| ((bits >> (18 - 6 * index)) & 0x3f) as u8)
}

fn role_byte(role: Role) -> u8 {
    match role {
        Role::Target => 0,
        Role::Source => 1,
    }
}

fn expand<const N: usize>(
    prk: &[u8; 32],
    name: &str,
    transcript_hash: &[u8; 32],
) -> Zeroizing<[u8; N]> {
    let hkdf = Hkdf::<Sha256>::from_prk(prk).expect("a 32-byte PRK");
    let mut info = label(name);
    info.extend_from_slice(transcript_hash);
    let mut out = Zeroizing::new([0u8; N]);
    hkdf.expand(&info, out.as_mut()).expect("a short output");
    out
}

pub(super) fn hmac(key: &[u8], parts: &[&[u8]]) -> [u8; 32] {
    let mut mac = HmacSha256::new_from_slice(key).expect("any key length");
    for part in parts {
        mac.update(part);
    }
    mac.finalize().into_bytes().into()
}

/// Constant time, through `hmac`'s own comparison.
pub(super) fn verify(key: &[u8], parts: &[&[u8]], tag: &[u8]) -> bool {
    let mut mac = HmacSha256::new_from_slice(key).expect("any key length");
    for part in parts {
        mac.update(part);
    }
    mac.verify_slice(tag).is_ok()
}
