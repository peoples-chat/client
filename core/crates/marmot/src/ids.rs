// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/common.rs (group ids), lib.rs
// (optional ids, relay endpoints) and conversions/group.rs (member references).
//! Parsing of the ids and addresses the front end sends.

use cgka_traits::{GroupId, TransportEndpoint};
use marmot_app::{account_id_hex_from_ref, npub_for_account_id};
use serde::Serialize;
use specta::Type;

use crate::error::CommandError;

/// MLS group ids are opaque bytes: 16 today, but of any length up to this many.
const MLS_GROUP_ID_MAX_LEN: usize = 1024;

/// The group id in `group_id_hex`.
pub fn group_id_from_hex(group_id_hex: &str) -> Result<GroupId, CommandError> {
    let group_id_hex = group_id_hex.trim();
    if group_id_hex.len() > MLS_GROUP_ID_MAX_LEN * 2 {
        return Err(invalid_hex(format!(
            "group id exceeds {MLS_GROUP_ID_MAX_LEN} bytes"
        )));
    }
    let bytes = hex::decode(group_id_hex).map_err(invalid_hex)?;
    if bytes.is_empty() {
        return Err(invalid_hex("group id must not be empty"));
    }
    Ok(GroupId::new(bytes))
}

/// The group id in lowercase hex; none when it is absent or blank.
pub fn optional_group_id_hex(group_id_hex: Option<String>) -> Result<Option<String>, CommandError> {
    match group_id_hex {
        Some(value) if !value.trim().is_empty() => {
            Ok(Some(hex::encode(group_id_from_hex(&value)?.as_slice())))
        }
        _ => Ok(None),
    }
}

/// The 32-byte message id in lowercase hex; none when it is absent or blank.
pub fn optional_message_id_hex(
    message_id_hex: Option<String>,
) -> Result<Option<String>, CommandError> {
    let Some(value) = message_id_hex else {
        return Ok(None);
    };
    let value = value.trim();
    if value.is_empty() {
        return Ok(None);
    }
    let bytes = hex::decode(value).map_err(invalid_hex)?;
    if bytes.len() != 32 {
        return Err(invalid_hex(format!(
            "expected 32-byte message id, got {} bytes",
            bytes.len()
        )));
    }
    Ok(Some(hex::encode(bytes)))
}

/// The relay URLs as endpoints: trimmed, without blanks and repeats, in order.
pub fn endpoints(urls: &[String]) -> Vec<TransportEndpoint> {
    let mut endpoints = Vec::new();
    for url in urls {
        let url = url.trim();
        if url.is_empty() {
            continue;
        }
        let endpoint = TransportEndpoint::from(url);
        if !endpoints.contains(&endpoint) {
            endpoints.push(endpoint);
        }
    }
    endpoints
}

/// A person, however they were written down.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MemberRef {
    /// What other commands take: the account id.
    pub member_ref: String,
    pub account_id_hex: String,
    pub npub: String,
}

/// The person named by a hex account id or an `npub`, alone or in a `nostr:` or `marmot://profile/` link.
pub fn normalize_member_ref(member_ref: &str) -> Result<MemberRef, CommandError> {
    let account_id_hex =
        account_id_hex_from_ref(&canonical_member_ref(member_ref)).map_err(invalid_identity)?;
    let npub = npub_for_account_id(&account_id_hex).map_err(invalid_identity)?;
    Ok(MemberRef {
        member_ref: account_id_hex.clone(),
        account_id_hex,
        npub,
    })
}

fn canonical_member_ref(member_ref: &str) -> String {
    let trimmed = member_ref.trim();
    let without_nostr = trimmed.strip_prefix("nostr:").unwrap_or(trimmed);
    let without_profile = without_nostr
        .strip_prefix("marmot://profile/")
        .unwrap_or(without_nostr);
    without_profile
        .split(['?', '#'])
        .next()
        .unwrap_or(without_profile)
        .trim_matches('/')
        .trim()
        .to_owned()
}

fn invalid_hex(details: impl ToString) -> CommandError {
    CommandError::InvalidHex {
        details: details.to_string(),
    }
}

fn invalid_identity(details: impl ToString) -> CommandError {
    CommandError::InvalidIdentity {
        details: details.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ACCOUNT: &str = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
    const NPUB: &str = "npub10xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqpkge6d";

    fn hex_details<T: std::fmt::Debug>(result: Result<T, CommandError>) -> String {
        match result {
            Err(CommandError::InvalidHex { details }) => details,
            other => panic!("expected InvalidHex, got {other:?}"),
        }
    }

    #[test]
    fn group_ids_are_trimmed_and_of_any_length_up_to_1024_bytes() {
        for (text, bytes) in [
            (format!(" {} ", "AB".repeat(16)), vec![0xab; 16]),
            ("ABCD".into(), vec![0xab, 0xcd]),
            ("ab".repeat(1024), vec![0xab; 1024]),
        ] {
            assert_eq!(
                group_id_from_hex(&text).expect("group id").as_slice(),
                bytes
            );
        }
    }

    #[test]
    fn bad_group_ids_say_what_is_wrong() {
        for (text, details) in [
            ("nothex".to_owned(), "Invalid character 'n' at position 0"),
            ("abc".into(), "Odd number of digits"),
            ("  ".into(), "group id must not be empty"),
            ("ab".repeat(1025), "group id exceeds 1024 bytes"),
        ] {
            assert_eq!(hex_details(group_id_from_hex(&text)), details);
        }
    }

    #[test]
    fn optional_group_ids_are_none_when_blank_and_lowercase_otherwise() {
        assert_eq!(optional_group_id_hex(None), Ok(None));
        assert_eq!(optional_group_id_hex(Some("   ".into())), Ok(None));
        assert_eq!(
            optional_group_id_hex(Some(format!(" {} ", "AB".repeat(16)))),
            Ok(Some("ab".repeat(16)))
        );
        assert_eq!(
            hex_details(optional_group_id_hex(Some("ab".repeat(1025)))),
            "group id exceeds 1024 bytes"
        );
    }

    #[test]
    fn message_ids_are_32_bytes_and_lowercase() {
        assert_eq!(optional_message_id_hex(None), Ok(None));
        assert_eq!(optional_message_id_hex(Some("  ".into())), Ok(None));
        assert_eq!(
            optional_message_id_hex(Some(format!(" {} ", "AB".repeat(32)))),
            Ok(Some("ab".repeat(32)))
        );
        assert_eq!(
            hex_details(optional_message_id_hex(Some("abcd".into()))),
            "expected 32-byte message id, got 2 bytes"
        );
        assert_eq!(
            hex_details(optional_message_id_hex(Some("nothex".into()))),
            "Invalid character 'n' at position 0"
        );
    }

    #[test]
    fn endpoints_are_trimmed_and_deduplicated_in_order() {
        let urls = [
            " wss://relay.one ",
            "",
            "wss://relay.two",
            "wss://relay.one",
            "  ",
        ]
        .map(str::to_owned);
        assert_eq!(
            endpoints(&urls),
            ["wss://relay.one", "wss://relay.two"].map(TransportEndpoint::from)
        );
    }

    #[test]
    fn every_way_to_write_a_person_gives_the_same_member() {
        for text in [
            ACCOUNT.to_owned(),
            ACCOUNT.to_uppercase(),
            format!("  {NPUB} "),
            format!("nostr:{NPUB}"),
            format!("marmot://profile/{NPUB}"),
            format!("marmot://profile/{NPUB}/?from=qr#top"),
            format!("nostr:marmot://profile/{ACCOUNT}"),
        ] {
            let member = normalize_member_ref(&text).expect("member");
            assert_eq!(member.member_ref, ACCOUNT, "{text}");
            assert_eq!(member.account_id_hex, ACCOUNT);
            assert_eq!(member.npub, NPUB);
        }
    }

    /// The fake back end answers the same way for these.
    #[test]
    fn what_is_not_a_person_is_an_invalid_identity() {
        for text in ["", "  ", "marmot://profile/", "not-a-public-key", "npub1x"] {
            assert!(
                matches!(
                    normalize_member_ref(text),
                    Err(CommandError::InvalidIdentity { .. })
                ),
                "{text}"
            );
        }
    }

    #[test]
    fn a_private_key_is_refused_and_not_repeated() {
        // The example in NIP-19.
        let nsec = "nsec1vl029mgpspedva04g90vltkh6fvh240zqtv9k0t9af8935ke9laqsnlfe5";
        for text in [nsec.to_owned(), format!("marmot://profile/{nsec}")] {
            let error = normalize_member_ref(&text).expect_err("a private key is not a member");
            assert_eq!(error.code(), "InvalidIdentity");
            assert!(!format!("{error} {error:?}").contains("vl029mgpsp"));
        }
    }
}
