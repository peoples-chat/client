// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Recipients/RecipientIdentifierQuery.swift and RecipientQueryModel.swift
// (resolution), and whitenoise-ios/Shared/NostrProfileReference.swift (what is a reference)
//! Who is meant by what was typed or pasted into a search for people.

use pc_rules::links::{AppLink, parse_link};
use serde::Serialize;
use specta::Type;

use super::{
    address::profile_address,
    fetch::Transport,
    nip05::{self, Resolution},
};
use crate::ids::{self, MemberRef};

/// Who was meant.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RecipientResolution {
    /// Not an identifier: search for it.
    None,
    Resolved {
        member: MemberRef,
        /// The Nostr address it was resolved through. Show it as verified only when the profile declares the same one.
        queried_nip05: Option<String>,
    },
    /// The address's domain knows nobody of that name.
    NoProfile,
    /// The lookup failed, and may be tried again.
    Failed,
    /// An identifier that cannot be looked up safely.
    Invalid,
}

pub async fn resolve(transport: &Transport, text: &str) -> RecipientResolution {
    let text = text.trim();
    if let Some(member) = profile_reference(text) {
        return RecipientResolution::Resolved {
            member,
            queried_nip05: None,
        };
    }
    let Some((name, domain)) = profile_address(text) else {
        return RecipientResolution::None;
    };
    match nip05::resolve(transport, &name, &domain).await {
        Resolution::Resolved { account_id_hex } => {
            match ids::normalize_member_ref(&account_id_hex) {
                Ok(member) => RecipientResolution::Resolved {
                    member,
                    queried_nip05: Some(format!("{name}@{domain}")),
                },
                Err(_) => RecipientResolution::NoProfile,
            }
        }
        Resolution::NoProfile => RecipientResolution::NoProfile,
        Resolution::Failed => RecipientResolution::Failed,
        Resolution::InvalidAddress => RecipientResolution::Invalid,
    }
}

/// The person a key, an `npub`, an `nprofile` or a link names: a link as the app opens one, so one of ours with an
/// invite names its person too.
fn profile_reference(text: &str) -> Option<MemberRef> {
    match parse_link(text)? {
        AppLink::Profile { npub, .. } => ids::normalize_member_ref(&npub).ok(),
        AppLink::Chat { .. } | AppLink::MalformedChat => None,
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use serde_json::json;

    use super::*;
    use crate::people::{nip05::tests::failing, testing::serving};

    const ALICE: &str = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
    const NPUB: &str = "npub10xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqpkge6d";

    fn offline() -> Transport {
        Arc::new(|_| panic!("fetched"))
    }

    #[tokio::test]
    async fn references_are_resolved_without_the_network() {
        let nprofile = marmot_app::nprofile_for_account_id(ALICE, &["wss://relay.example".into()])
            .expect("nprofile");
        for text in [
            ALICE.to_owned(),
            ALICE.to_uppercase(),
            format!(" {NPUB} "),
            NPUB.to_uppercase(),
            format!("NOSTR:{NPUB}"),
            format!("nostr:{nprofile}"),
            nprofile.to_uppercase(),
            format!("marmot://profile/{NPUB}"),
            format!("Marmot://Profile/{NPUB}/?from=qr#top"),
            format!("marmot://{NPUB}"),
            format!("peopleschat://profile/{NPUB}"),
            // #1114: the link the app shares, also with an invite.
            format!("https://on.peoples.chat/{NPUB}"),
            format!("https://on.peoples.chat/{NPUB}#Ab-_0123456789abcdefgh"),
        ] {
            match resolve(&offline(), &text).await {
                RecipientResolution::Resolved {
                    member,
                    queried_nip05: None,
                } => {
                    assert_eq!(member.account_id_hex, ALICE, "{text}");
                    assert_eq!(member.npub, NPUB);
                }
                other => panic!("{text}: {other:?}"),
            }
        }
    }

    #[tokio::test]
    async fn names_and_broken_references_are_searched_for() {
        let mixed = format!("nPub1{}", &NPUB[5..]);
        let long = format!("{NPUB}?{}", "a".repeat(4096));
        for text in [
            "",
            "  ",
            "Alice",
            "alice@",
            "npub1x",
            "marmot://",
            "marmot://profile/",
            "marmot://chat/0123456789abcdef0123456789abcdef",
            "https://example.com/npub10xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqpkge6d",
            "nsec1vl029mgpspedva04g90vltkh6fvh240zqtv9k0t9af8935ke9laqsnlfe5",
            mixed.as_str(),
            long.as_str(),
        ] {
            assert_eq!(
                resolve(&offline(), text).await,
                RecipientResolution::None,
                "{text}"
            );
        }
    }

    #[tokio::test]
    async fn addresses_are_looked_up() {
        let known = serving(json!({ "names": { "alice": ALICE } }));
        match resolve(&known, " Alice@Example.com ").await {
            RecipientResolution::Resolved {
                member,
                queried_nip05,
            } => {
                assert_eq!(member.member_ref, ALICE);
                assert_eq!(queried_nip05.as_deref(), Some("alice@example.com"));
            }
            other => panic!("{other:?}"),
        }
        assert_eq!(
            resolve(&serving(json!({})), "alice@example.com").await,
            RecipientResolution::NoProfile
        );
        assert_eq!(
            resolve(&failing(), "alice@example.com").await,
            RecipientResolution::Failed
        );
    }
}
