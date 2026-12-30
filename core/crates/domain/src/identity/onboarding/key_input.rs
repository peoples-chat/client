// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/NostrProfileReference.swift (normalizedNsec),
// whitenoise-mac/whitenoise-mac/Views/Onboarding/OnboardingKeyField.swift (singleLine) and
// whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/core/IdentityEntryInput.kt (encrypted secret keys,
// scannedValue)
//! What the text of the sign-in's key form is: a private key, its password-protected copy, a link to a remote signer,
//! or none of them. The page asks, and reads no key itself.

use nostr::prelude::{FromBech32, SecretKey, ToBech32};
use serde::{Deserialize, Serialize};
use specta::Type;
use zeroize::Zeroizing;

use crate::nip46::is_bunker_link;

/// Longer text is no key, and is not read.
const MAX_TEXT: usize = 4096;

/// Where the text is from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum KeyInputFrom {
    /// The key field, as it stands: a space in it is the user's to see.
    Field,
    /// A scanned code or a file: it can be wrapped over lines, and can have `nostr:` before the key.
    Read,
}

/// What a text is to the key form.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum KeyInput {
    /// A private key as NIP-19 writes it (`nsec1…`), in lower case and without what was around it.
    PrivateKey {
        nsec: String,
    },
    /// A password-protected copy of one (NIP-49, `ncryptsec1…`), in lower case and without spaces, line breaks and a
    /// `nostr:` before it. Only its shape was looked at: whether it opens is `open_protected_key`'s to say.
    ProtectedKey {
        copy: String,
    },
    /// A NIP-46 `bunker://` link: the remote signer's flow takes it.
    BunkerLink,
    None,
}
crate::ipc::redact!(KeyInput);

pub fn classify(text: &str, from: KeyInputFrom) -> KeyInput {
    if text.len() > MAX_TEXT {
        return KeyInput::None;
    }
    let compact = Zeroizing::new(without_spaces(text));
    let private = match from {
        KeyInputFrom::Field => private_key(text),
        KeyInputFrom::Read => private_key(after_scheme(&compact)),
    };
    if let Some(nsec) = private {
        return KeyInput::PrivateKey { nsec };
    }
    if let Some(copy) = protected_copy(&compact) {
        return KeyInput::ProtectedKey { copy };
    }
    if from == KeyInputFrom::Field && is_bunker_link(text) {
        return KeyInput::BunkerLink;
    }
    KeyInput::None
}

/// A key copied from a note or a terminal can be wrapped over lines. It has no spaces of its own.
fn without_spaces(text: &str) -> String {
    text.chars()
        .filter(|letter| !letter.is_whitespace())
        .collect()
}

fn after_scheme(text: &str) -> &str {
    match text.get(..6) {
        Some(scheme) if scheme.eq_ignore_ascii_case("nostr:") => &text[6..],
        _ => text,
    }
}

/// The private key in `text`, in lower case; none for anything else, also with a wrong checksum. Bech32 is in one case
/// or the other, never in both.
fn private_key(text: &str) -> Option<String> {
    let text = text.trim();
    let lower = Zeroizing::new(text.to_ascii_lowercase());
    if (text != lower.as_str() && text != text.to_ascii_uppercase()) || !lower.starts_with("nsec1")
    {
        return None;
    }
    SecretKey::from_bech32(lower.as_str())
        .ok()?
        .to_bech32()
        .ok()
}

/// NIP-49 copies are not of one length, so only their shape is looked at.
fn protected_copy(compact: &str) -> Option<String> {
    let lower = compact.to_ascii_lowercase();
    if compact != lower && compact != compact.to_ascii_uppercase() {
        return None;
    }
    let bare = after_scheme(&lower);
    let body = bare.strip_prefix("ncryptsec1")?;
    let bech32 = |letter: u8| b"qpzry9x8gf2tvdw0s3jn54khce6mua7l".contains(&letter);
    ((50..=300).contains(&body.len()) && body.bytes().all(bech32)).then(|| bare.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    // NIP-19's and NIP-49's test vectors.
    const NSEC: &str = "nsec1vl029mgpspedva04g90vltkh6fvh240zqtv9k0t9af8935ke9laqsnlfe5";
    const COPY: &str = "ncryptsec1qgg9947rlpvqu76pj5ecreduf9jxhselq2nae2kghhvd5g7dgjtcxfqtd67p9m0w57lspw8gsq6yphnm8623nsl8xn9j4jdzz84zm3frztj3z7s35vpzmqf6ksu8r89qk5z2zxfmu5gv8th8wclt0h4p";

    fn private() -> KeyInput {
        KeyInput::PrivateKey {
            nsec: NSEC.to_owned(),
        }
    }

    fn protected() -> KeyInput {
        KeyInput::ProtectedKey {
            copy: COPY.to_owned(),
        }
    }

    fn is(found: &KeyInput, wanted: &KeyInput) -> bool {
        found == wanted
    }

    #[test]
    fn the_field_holds_a_private_key_in_one_case_with_its_checksum() {
        for text in [NSEC.to_owned(), format!("  {NSEC}\n"), NSEC.to_uppercase()] {
            assert!(
                is(&classify(&text, KeyInputFrom::Field), &private()),
                "{text}"
            );
        }
        let mixed = format!("{}{}", &NSEC[..20], NSEC[20..].to_uppercase());
        let wrong_checksum = format!("{}q", &NSEC[..NSEC.len() - 1]);
        let with_a_space = format!("{} {}", &NSEC[..20], &NSEC[20..]);
        for text in [
            String::new(),
            "nsec1".to_owned(),
            "nsec1notakey".to_owned(),
            NSEC[..NSEC.len() - 1].to_owned(),
            NSEC.replace("vl029", "vl028"),
            "ab".repeat(32),
            mixed,
            wrong_checksum,
            // A typed space is left to see.
            with_a_space,
            format!("nostr:{NSEC}"),
            format!("{NSEC}{NSEC}"),
            "npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg".to_owned(),
            "a".repeat(MAX_TEXT + 1),
        ] {
            assert!(
                is(&classify(&text, KeyInputFrom::Field), &KeyInput::None),
                "{text}"
            );
        }
    }

    #[test]
    fn a_protected_copy_is_known_by_its_shape_however_it_was_wrapped() {
        let wrapped = format!("  nostr:{}\n{}\n", &COPY[..40], &COPY[40..]);
        for from in [KeyInputFrom::Field, KeyInputFrom::Read] {
            for text in [COPY.to_owned(), COPY.to_uppercase(), wrapped.clone()] {
                assert!(is(&classify(&text, from), &protected()), "{text}");
            }
            let mixed = format!("{}{}", &COPY[..20], COPY[20..].to_uppercase());
            for text in [
                mixed,
                "ncryptsec1".to_owned(),
                format!("ncryptsec1{}", "q".repeat(49)),
                format!("ncryptsec1{}", "q".repeat(301)),
                // `b`, `i`, `o` and `1` are no bech32.
                format!("ncryptsec1{}b", "q".repeat(60)),
            ] {
                assert!(is(&classify(&text, from), &KeyInput::None), "{text}");
            }
            // Whether it opens is not said here.
            let shaped = format!("ncryptsec1{}", "q".repeat(60));
            assert!(matches!(
                classify(&shaped, from),
                KeyInput::ProtectedKey { .. }
            ));
        }
    }

    #[test]
    fn a_code_or_a_file_holds_a_key_that_can_be_wrapped_and_named() {
        let wrapped = format!("{}\n {}\n", &NSEC[..30], &NSEC[30..]);
        for text in [
            NSEC.to_owned(),
            wrapped,
            format!("nostr:{NSEC}"),
            format!("NOSTR:{}", NSEC.to_uppercase()),
        ] {
            assert!(
                is(&classify(&text, KeyInputFrom::Read), &private()),
                "{text}"
            );
        }
        let npub = "npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg";
        let profile = format!("marmot://profile/{npub}");
        let others = ["", "hello", "bunker://abc?relay=wss://relay.example"];
        for text in others.into_iter().chain([npub, profile.as_str()]) {
            assert!(
                is(&classify(text, KeyInputFrom::Read), &KeyInput::None),
                "{text}"
            );
        }
    }

    #[test]
    fn a_bunker_link_in_the_field_is_for_the_remote_signer() {
        for text in ["bunker://abc", "  BUNKER://abc?relay=wss://relay.example "] {
            assert!(
                is(&classify(text, KeyInputFrom::Field), &KeyInput::BunkerLink),
                "{text}"
            );
        }
        for text in ["bunker:abc", "nostrconnect://abc", "a bunker://abc"] {
            assert!(
                is(&classify(text, KeyInputFrom::Field), &KeyInput::None),
                "{text}"
            );
        }
    }

    #[test]
    fn a_key_is_not_in_what_is_logged() {
        let logged = format!("{:?}", classify(NSEC, KeyInputFrom::Field));
        assert!(!logged.contains(&NSEC[5..]), "{logged}");
    }
}
