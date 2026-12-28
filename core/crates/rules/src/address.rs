// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/Shared/ContentSanitizer.swift (imageURL, profileAddress, groupName) and Hex.swift
// (normalized32Bytes)
//! Which addresses in what other people wrote may be used.

use url::Url;

use crate::chars::{is_invisible, keeps_text};
pub use crate::hosts::{is_non_public_host, is_non_public_resolved};

const MAX_PROFILE_ADDRESS_BYTES: usize = 254;
const MAX_IMAGE_URL_BYTES: usize = 2048;
/// 100 characters of at most 8 scalars each.
const MAX_GROUP_NAME_SCALARS: usize = 800;

/// The name and the domain, in lowercase, of a well-formed Nostr address (NIP-05) on a public host.
pub fn profile_address(raw: &str) -> Option<(String, String)> {
    let stripped: String = raw.chars().filter(|c| keeps_text(*c)).collect();
    let text = stripped.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() || text.len() > MAX_PROFILE_ADDRESS_BYTES {
        return None;
    }
    let (name, domain) = text.split_once('@')?;
    let (name, domain) = (name.to_lowercase(), domain.to_lowercase());
    (is_local_part(&name) && is_domain(&domain)).then_some((name, domain))
}

/// An address a picture may be fetched from: HTTPS, at the usual port of a public host.
pub fn image_url(raw: &str) -> Option<Url> {
    const SCHEME: &str = "https://";
    let text = raw.trim();
    if text.len() > MAX_IMAGE_URL_BYTES
        || text
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || c == '\\')
        || !text.get(..SCHEME.len())?.eq_ignore_ascii_case(SCHEME)
    {
        return None;
    }
    // The host as it was written: the parser makes one of the many spellings of an IP address.
    let authority = text[SCHEME.len()..].split(['/', '?', '#']).next()?;
    if authority.contains('@') {
        return None;
    }
    let written = match authority.rsplit_once(':') {
        Some((host, port)) if port.bytes().all(|b| b.is_ascii_digit()) => host,
        _ => authority,
    };
    // An IPv6 address has colons of its own.
    let written = if authority.ends_with(']') {
        authority
    } else {
        written
    };
    let url = Url::parse(text).ok()?;
    let safe = !is_non_public_host(written)
        && !is_non_public_host(url.host_str()?)
        && url.port().is_none();
    safe.then_some(url)
}

/// A 32-byte id in lowercase hex.
pub fn hex32(raw: &str) -> Option<String> {
    let text = raw.trim();
    (text.len() == 64 && text.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| text.to_ascii_lowercase())
}

/// A group's name as one line of visible text, or none. The screen cuts it to the room it has.
pub fn group_name(raw: &str) -> Option<String> {
    let kept: String = raw.chars().filter(|c| keeps_text(*c)).collect();
    let line = kept.split_whitespace().collect::<Vec<_>>().join(" ");
    let visible: String = line
        .chars()
        .filter(|c| !is_invisible(*c))
        .take(MAX_GROUP_NAME_SCALARS)
        .collect();
    (!visible.is_empty()).then_some(visible)
}

fn is_local_part(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"._-+".contains(&b))
}

fn is_domain(domain: &str) -> bool {
    if domain.len() > 253 || !domain.contains('.') || is_non_public_host(domain) {
        return false;
    }
    let has_letter = |label: &str| label.bytes().any(|b| b.is_ascii_lowercase());
    domain.rsplit('.').next().is_some_and(has_letter)
        && domain.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_of_people_are_put_in_one_form() {
        for (raw, name, domain) in [
            ("Alice@Example.com", "alice", "example.com"),
            ("  _@example.com ", "_", "example.com"),
            ("a.b-c_d+e@sub.example.co", "a.b-c_d+e", "sub.example.co"),
            ("al\u{200b}ice@exam\u{202e}ple.com", "alice", "example.com"),
        ] {
            assert_eq!(
                profile_address(raw),
                Some((name.to_owned(), domain.to_owned())),
                "{raw:?}"
            );
        }
    }

    #[test]
    fn what_is_not_an_address_of_a_person_is_refused() {
        for raw in [
            "",
            "alice",
            "alice@",
            "@example.com",
            "a@b@example.com",
            "a@localhost",
            "a@127.0.0.1",
            "a@8.8.8.8",
            "a@example",
            "a@example.123",
            "a@-example.com",
            "a@example-.com",
            "a@example..com",
            "a@exa mple.com",
            "a@[::1]",
            "a@example.com:8443",
            "é@example.com",
            "a@exämple.com",
        ] {
            assert_eq!(profile_address(raw), None, "{raw:?}");
        }
        let long = |name: usize, label: usize| {
            profile_address(&format!("{}@{}.com", "a".repeat(name), "b".repeat(label)))
        };
        assert!(long(64, 63).is_some());
        assert!(long(65, 63).is_none());
        assert!(long(64, 64).is_none());
    }

    #[test]
    fn pictures_come_from_public_https_addresses_only() {
        for raw in [
            "https://cdn.example/a.png",
            " https://cdn.example:443/a%20b.png?size=2#x ",
            "HTTPS://CDN.example/a.png",
            "https://93.184.216.34/a.png",
            "https://[2001:4860:4860::8888]/a.png",
            "https://[2001:4860:4860::8888]:443/a.png",
        ] {
            assert!(image_url(raw).is_some(), "{raw}");
        }
        for raw in [
            "",
            "http://cdn.example/a.png",
            "data:image/png;base64,AA",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "https://",
            "https:///a.png",
            "https://user@cdn.example/a.png",
            "https://user:pass@cdn.example/a.png",
            "https://cdn.example:8443/a.png",
            "https://localhost/a.png",
            "https://localhost./a.png",
            "https://127.0.0.1/a.png",
            "https://127.1/a.png",
            "https://2130706433/a.png",
            "https://134744072/a.png",
            "https://0x7f000001/a.png",
            "https://127.0.0.01/a.png",
            "https://169.254.169.254/latest/meta-data/",
            "https://198.18.0.1/a.png",
            "https://198.51.100.1/a.png",
            "https://[::1]/a.png",
            "https://[::1]:443/a.png",
            "https://[ff02::1]/a.png",
            "https://[2002:7f00:1::]/a.png",
            "https://[fec0::1]/a.png",
            "https://[2001:db8::1]/a.png",
            "https://[64:ff9b:1::1]/a.png",
            "https://cdn.example\\@127.0.0.1/a.png",
            "https://cdn.example/a b.png",
        ] {
            assert!(image_url(raw).is_none(), "{raw}");
        }
        let long = |length: usize| format!("https://cdn.example/{}", "a".repeat(length - 20));
        assert!(image_url(&long(2048)).is_some());
        assert!(image_url(&long(2049)).is_none());
    }

    #[test]
    fn group_names_are_one_visible_line() {
        assert_eq!(group_name(" a \n b\t c "), Some("a b c".into()));
        assert_eq!(group_name("a\u{200d}b\u{202e}c"), Some("abc".into()));
        for blank in ["", "  ", "\u{200b}", "\u{2800}\u{3164}"] {
            assert_eq!(group_name(blank), None, "{blank:?}");
        }
        assert_eq!(group_name(&"x".repeat(900)).map(|n| n.len()), Some(800));
    }

    #[test]
    fn ids_are_32_bytes_of_ascii_hex() {
        assert_eq!(
            hex32(&format!(" {} ", "AB".repeat(32))),
            Some("ab".repeat(32))
        );
        assert_eq!(hex32(&"ab".repeat(31)), None);
        assert_eq!(hex32(&"g".repeat(64)), None);
    }
}
