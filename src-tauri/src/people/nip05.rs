// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Recipients/Nip05Resolver.swift (its tests from
// whitenoise-ios/whitenoise-iosTests/Nip05ResolverTests.swift)
//! Nostr addresses (NIP-05): which key a `name@domain` stands for.

use std::time::Duration;

use serde::Serialize;
use serde_json::{Map, Value};
use specta::Type;
use url::Url;

use super::{
    address::{hex32, profile_address},
    fetch::{FetchRequest, Transport},
};

const MAX_DOCUMENT_BYTES: usize = 32 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Resolution {
    Resolved {
        account_id_hex: String,
    },
    /// The document names no valid key for this name.
    NoProfile,
    /// The document could not be fetched or read.
    Failed,
    /// The address cannot be looked up safely.
    InvalidAddress,
}

/// Whether the address in a profile is that person's.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Nip05Verification {
    Verified,
    /// It is no address, or somebody else's.
    Mismatch,
    /// Nothing is known; it may be tried again.
    LookupFailed,
}

fn lookup_url(name: &str, domain: &str) -> Option<Url> {
    let (name, domain) = profile_address(&format!("{name}@{domain}"))?;
    let mut url = Url::parse(&format!("https://{domain}/.well-known/nostr.json")).ok()?;
    url.query_pairs_mut().append_pair("name", &name);
    (url.host_str() == Some(domain.as_str())).then_some(url)
}

pub(crate) async fn resolve(transport: &Transport, name: &str, domain: &str) -> Resolution {
    let Some(url) = lookup_url(name, domain) else {
        return Resolution::InvalidAddress;
    };
    let request = FetchRequest {
        url,
        accept: "application/json",
        timeout: REQUEST_TIMEOUT,
        max_bytes: MAX_DOCUMENT_BYTES,
        media_types: &[],
    };
    let Ok(document) = transport(request).await else {
        return Resolution::Failed;
    };
    let Ok(document) = serde_json::from_slice::<Map<String, Value>>(&document) else {
        return Resolution::Failed;
    };
    match account_id_in(&document, name) {
        Some(account_id_hex) => Resolution::Resolved { account_id_hex },
        None => Resolution::NoProfile,
    }
}

fn account_id_in(document: &Map<String, Value>, name: &str) -> Option<String> {
    let names = document.get("names")?.as_object()?;
    let wanted = name.to_lowercase();
    let raw = names.get(&wanted).and_then(Value::as_str).or_else(|| {
        names
            .iter()
            .find(|(key, _)| key.to_lowercase() == wanted)
            .and_then(|(_, value)| value.as_str())
    })?;
    hex32(raw)
}

pub(crate) async fn verify(
    transport: &Transport,
    declared_address: &str,
    account_id_hex: &str,
) -> Nip05Verification {
    let Some((name, domain)) = profile_address(declared_address) else {
        return Nip05Verification::Mismatch;
    };
    match resolve(transport, &name, &domain).await {
        Resolution::Resolved { account_id_hex: id } if id == account_id_hex.to_lowercase() => {
            Nip05Verification::Verified
        }
        Resolution::Failed => Nip05Verification::LookupFailed,
        _ => Nip05Verification::Mismatch,
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use std::sync::Arc;

    use serde_json::json;

    use super::*;
    use crate::people::fetch::FetchError;

    const ALICE: &str = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
    const BOB: &str = "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5";

    /// Answers every request with this document.
    pub(crate) fn serving(document: Value) -> Transport {
        answering(Ok(document.to_string().into_bytes()))
    }

    pub(crate) fn answering(answer: Result<Vec<u8>, FetchError>) -> Transport {
        Arc::new(move |_| {
            let answer = answer.clone();
            Box::pin(async move { answer })
        })
    }

    pub(crate) fn failing() -> Transport {
        answering(Err(FetchError::TimedOut))
    }

    async fn resolved(document: Value) -> Resolution {
        resolve(&serving(document), "alice", "example.com").await
    }

    #[test]
    fn the_document_is_asked_for_at_the_domain_over_https() {
        let url = lookup_url("Alice", "Example.com").expect("URL");
        assert_eq!(
            url.as_str(),
            "https://example.com/.well-known/nostr.json?name=alice"
        );
        let url = lookup_url("a+b", "example.com").expect("URL");
        assert_eq!(url.query(), Some("name=a%2Bb"));
    }

    #[tokio::test]
    async fn the_request_is_small_and_short() {
        let transport: Transport = Arc::new(|request| {
            assert_eq!(request.max_bytes, 32 * 1024);
            assert_eq!(request.timeout, Duration::from_secs(8));
            assert_eq!(request.accept, "application/json");
            Box::pin(async { Ok(b"[]".to_vec()) })
        });
        assert_eq!(
            resolve(&transport, "a", "example.com").await,
            Resolution::Failed
        );
    }

    #[tokio::test]
    async fn unsafe_addresses_are_never_fetched() {
        let transport: Transport = Arc::new(|_| panic!("fetched"));
        for domain in [
            "127.0.0.1",
            "10.0.0.8",
            "8.8.8.8",
            "localhost",
            "[::1]",
            "example.com:8443",
            "user@example.com",
            "exa mple.com",
        ] {
            assert_eq!(
                resolve(&transport, "a", domain).await,
                Resolution::InvalidAddress,
                "{domain}"
            );
        }
    }

    #[tokio::test]
    async fn names_and_keys_are_compared_in_any_case() {
        for document in [
            json!({ "names": { "alice": ALICE.to_uppercase() } }),
            json!({ "names": { "Alice": format!(" {ALICE} ") } }),
        ] {
            assert_eq!(
                resolved(document).await,
                Resolution::Resolved {
                    account_id_hex: ALICE.into()
                }
            );
        }
    }

    #[tokio::test]
    async fn a_document_without_a_valid_key_for_the_name_has_no_profile() {
        for document in [
            json!({ "names": { "bob": ALICE } }),
            json!({ "names": { "alice": "nope" } }),
            json!({ "names": { "alice": 7 } }),
            json!({ "names": [1, 2] }),
            json!({ "names": { "alice": "ff".repeat(31) } }),
            json!({}),
        ] {
            let shown = document.to_string();
            assert_eq!(resolved(document).await, Resolution::NoProfile, "{shown}");
        }
    }

    #[tokio::test]
    async fn what_cannot_be_fetched_or_read_failed() {
        assert_eq!(resolved(json!([])).await, Resolution::Failed);
        for transport in [answering(Ok(b"not json".to_vec())), failing()] {
            assert_eq!(
                resolve(&transport, "alice", "example.com").await,
                Resolution::Failed
            );
        }
    }

    #[tokio::test]
    async fn an_address_is_verified_when_it_resolves_back_to_the_same_key() {
        use Nip05Verification::{LookupFailed, Mismatch, Verified};
        let transport = serving(json!({ "names": { "alice": ALICE } }));
        let upper = ALICE.to_uppercase();
        for (address, id, expected) in [
            ("alice@example.com", upper.as_str(), Verified),
            ("alice@example.com", BOB, Mismatch),
            ("bob@example.com", ALICE, Mismatch),
            ("not-an-address", ALICE, Mismatch),
        ] {
            assert_eq!(verify(&transport, address, id).await, expected, "{address}");
        }
        assert_eq!(
            verify(&failing(), "alice@example.com", ALICE).await,
            LookupFailed
        );
    }
}
