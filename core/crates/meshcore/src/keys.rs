// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/src/radio/keys.rs. Brian allowed taking the radio code
// from main (2026-12-03). White Noise has no radio.
//! Keys for radio messages in a direct chat. Each member's app makes a random key of its own for the chat and mesh, and
//! puts it in its radio record, which lives in the chat's state (P15). The key encrypts what that member sends by radio,
//! and nothing else. The rules for packets are in docs/radio-format-v0.md, "Where the keys come from".

use zeroize::Zeroizing;

/// Key length in bytes, for a 256-bit AEAD such as ChaCha20-Poly1305.
pub const RADIO_KEY_BYTES: usize = 32;

/// A key for what one member sends in one chat over one mesh. Wiped when dropped.
pub type RadioKey = Zeroizing<[u8; RADIO_KEY_BYTES]>;

/// A new random key.
pub fn new_radio_key() -> RadioKey {
    let mut key = Zeroizing::new([0; RADIO_KEY_BYTES]);
    getrandom::fill(key.as_mut()).expect("the system's randomness");
    key
}

/// The key in `hex`, if it is one.
pub fn radio_key_from_hex(hex: &str) -> Option<RadioKey> {
    let mut key = Zeroizing::new([0; RADIO_KEY_BYTES]);
    hex::decode_to_slice(hex, key.as_mut()).ok()?;
    Some(key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_are_random_and_read_back_from_hex() {
        let key = new_radio_key();
        assert_ne!(*key, *new_radio_key());
        assert_eq!(
            *radio_key_from_hex(&hex::encode(key.as_slice())).unwrap(),
            *key
        );
        assert!(radio_key_from_hex("abcd").is_none());
        assert!(radio_key_from_hex(&"zz".repeat(32)).is_none());
    }
}
