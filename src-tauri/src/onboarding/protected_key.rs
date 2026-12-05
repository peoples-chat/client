// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/core/IdentityEntryInput.kt (what an
// encrypted secret key is) and whitenoise-mac/whitenoise-mac/Views/Settings/EncryptedPrivateKeyExportSheet.swift (the copy
// it opens: NIP-49, `ncryptsec1…`)
//! The password-protected copy of a key (NIP-49), opened at sign-in. See docs/key-export.md.

use nostr::prelude::{EncryptedSecretKey, FromBech32, ToBech32};
use serde::Serialize;
use specta::Type;
use zeroize::Zeroizing;

/// The most text taken for a protected copy. One is 162 characters; a file or a code holds little more.
const MAX_TEXT: usize = 1024;

/// What became of a protected copy and its password.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ProtectedKeyOutcome {
    /// The password opened it: the private key (`nsec1…`), to sign in with at once.
    Opened { nsec: String },
    /// The password does not open it. The copy itself is fine.
    WrongPassword,
    /// The text is no protected copy of a key.
    NotAKey,
    /// A protected copy, made with more work than this device does for it (NIP-49's `LOG_N` above
    /// [`EncryptedSecretKey::MAX_LOG_N`]).
    Unsupported,
}

// The key is not to reach a log.
impl std::fmt::Debug for ProtectedKeyOutcome {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let name = match self {
            Self::Opened { .. } => "Opened",
            Self::WrongPassword => "WrongPassword",
            Self::NotAKey => "NotAKey",
            Self::Unsupported => "Unsupported",
        };
        formatter.write_str(name)
    }
}

/// The protected copy in `text` (`ncryptsec1…`, also after `nostr:` and with spaces or line breaks in it), if it is one.
pub fn parse(text: &str) -> Option<EncryptedSecretKey> {
    if text.len() > MAX_TEXT {
        return None;
    }
    let compact: Zeroizing<String> =
        Zeroizing::new(text.chars().filter(|it| !it.is_whitespace()).collect());
    let lower = Zeroizing::new(compact.to_lowercase());
    let bare = lower.strip_prefix("nostr:").unwrap_or(&lower);
    if !bare.starts_with("ncryptsec1") {
        return None;
    }
    EncryptedSecretKey::from_bech32(bare).ok()
}

/// Opens the protected copy in `text` with `password`. Takes as long as NIP-49 makes it: run it off the async workers.
pub fn open(text: &str, password: &str) -> ProtectedKeyOutcome {
    let Some(encrypted) = parse(text) else {
        return ProtectedKeyOutcome::NotAKey;
    };
    match encrypted.log_n() {
        0 => return ProtectedKeyOutcome::NotAKey,
        log_n if log_n > EncryptedSecretKey::MAX_LOG_N => return ProtectedKeyOutcome::Unsupported,
        _ => {}
    }
    // The copy is whole (it parsed), and its work is in bounds: what fails now is the password.
    let Ok(secret) = encrypted.decrypt(password) else {
        return ProtectedKeyOutcome::WrongPassword;
    };
    match secret.to_bech32() {
        Ok(nsec) => ProtectedKeyOutcome::Opened { nsec },
        Err(_) => ProtectedKeyOutcome::NotAKey,
    }
}

#[cfg(test)]
mod tests {
    use nostr::prelude::{KeySecurity, Keys, SecretKey};

    use super::*;

    /// NIP-49's own example: the password is "nostr".
    const EXAMPLE: &str = "ncryptsec1qgg9947rlpvqu76pj5ecreduf9jxhselq2nae2kghhvd5g7dgjtcxfqtd67p9m0w57lspw8gsq6yphnm8623nsl8xn9j4jdzz84zm3frztj3z7s35vpzmqf6ksu8r89qk5z2zxfmu5gv8th8wclt0h4p";
    const EXAMPLE_KEY: &str = "3501454135014541350145413501453fefb02227e449e57cf4d3a3ce05378683";

    fn opened(outcome: ProtectedKeyOutcome) -> SecretKey {
        match outcome {
            ProtectedKeyOutcome::Opened { nsec } => SecretKey::from_bech32(&nsec).expect("an nsec"),
            other => panic!("not opened: {other:?}"),
        }
    }

    #[test]
    fn the_right_password_opens_the_copy() {
        let secret = opened(open(EXAMPLE, "nostr"));
        assert_eq!(secret.to_secret_hex(), EXAMPLE_KEY);
    }

    #[test]
    fn a_copy_made_here_opens_with_its_password_also_written_otherwise() {
        let keys = Keys::generate();
        // NIP-49 normalises the password (NFKC): full-width letters are the same password.
        let copy = EncryptedSecretKey::new(
            keys.secret_key(),
            "ｎｏｓｔｒ pass",
            16,
            KeySecurity::Medium,
        )
        .expect("encrypt")
        .to_bech32()
        .expect("bech32");
        let secret = opened(open(&copy, "nostr pass"));
        assert_eq!(Keys::new(secret).public_key(), keys.public_key());
        // Wrapped over lines, upper case, after `nostr:`, as a file or a note can have it.
        let wrapped = format!(
            "  nostr:{}\n{}\n",
            copy[..80].to_uppercase(),
            copy[80..].to_uppercase()
        );
        let secret = opened(open(&wrapped, "nostr pass"));
        assert_eq!(Keys::new(secret).public_key(), keys.public_key());
    }

    #[test]
    fn a_wrong_password_is_refused() {
        assert_eq!(open(EXAMPLE, "Nostr"), ProtectedKeyOutcome::WrongPassword);
        assert_eq!(open(EXAMPLE, ""), ProtectedKeyOutcome::WrongPassword);
        assert_eq!(open(EXAMPLE, "nostr "), ProtectedKeyOutcome::WrongPassword);
    }

    #[test]
    fn anything_else_is_not_a_key() {
        let keys = Keys::generate();
        let nsec = keys.secret_key().to_bech32().expect("nsec");
        let npub = keys.public_key().to_bech32().expect("npub");
        let mut broken = EXAMPLE.to_owned();
        broken.replace_range(20..21, if &EXAMPLE[20..21] == "q" { "p" } else { "q" });
        let long = format!("{EXAMPLE}{}", " ".repeat(MAX_TEXT));
        for text in [
            "",
            "nostr",
            nsec.as_str(),
            npub.as_str(),
            "ncryptsec1",
            &EXAMPLE[..EXAMPLE.len() - 1],
            broken.as_str(),
            "https://example.com/menu",
            long.as_str(),
        ] {
            assert_eq!(open(text, "nostr"), ProtectedKeyOutcome::NotAKey, "{text}");
        }
    }

    #[test]
    fn a_copy_that_would_take_too_much_memory_is_not_opened() {
        let keys = Keys::generate();
        let make = |log_n: u8| {
            let mut bytes =
                EncryptedSecretKey::new(keys.secret_key(), "pass", 1, KeySecurity::Unknown)
                    .expect("encrypt")
                    .as_vec();
            bytes[1] = log_n;
            EncryptedSecretKey::from_slice(&bytes)
                .expect("parse")
                .to_bech32()
                .expect("bech32")
        };
        assert_eq!(
            open(&make(EncryptedSecretKey::MAX_LOG_N + 1), "pass"),
            ProtectedKeyOutcome::Unsupported
        );
        assert_eq!(open(&make(40), "pass"), ProtectedKeyOutcome::Unsupported);
        assert_eq!(open(&make(0), "pass"), ProtectedKeyOutcome::NotAKey);
    }

    #[test]
    fn the_key_never_reaches_a_log() {
        let outcome = open(EXAMPLE, "nostr");
        assert_eq!(format!("{outcome:?}"), "Opened");
    }
}
