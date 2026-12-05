// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/Shared/ContentSanitizer.swift (imageURL, profileAddress, groupName and the address
// ranges) and Hex.swift (normalized32Bytes)
//! Which addresses in what other people wrote may be used.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

use url::Url;

const MAX_PROFILE_ADDRESS_BYTES: usize = 254;
const MAX_IMAGE_URL_BYTES: usize = 2048;
/// 100 characters of at most 8 scalars each.
const MAX_GROUP_NAME_SCALARS: usize = 800;

/// The name and the domain, in lowercase, of a well-formed Nostr address (NIP-05) on a public host.
pub(crate) fn profile_address(raw: &str) -> Option<(String, String)> {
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
pub(crate) fn image_url(raw: &str) -> Option<Url> {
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
pub(crate) fn hex32(raw: &str) -> Option<String> {
    let text = raw.trim();
    (text.len() == 64 && text.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| text.to_ascii_lowercase())
}

/// A group's name as one line of visible text, or none. The screen cuts it to the room it has.
pub(crate) fn group_name(raw: &str) -> Option<String> {
    let kept: String = raw.chars().filter(|c| keeps_text(*c)).collect();
    let line = kept.split_whitespace().collect::<Vec<_>>().join(" ");
    let visible: String = line
        .chars()
        .filter(|c| !is_invisible(*c))
        .take(MAX_GROUP_NAME_SCALARS)
        .collect();
    (!visible.is_empty()).then_some(visible)
}

/// Neither a control character nor one that changes how the text around it reads.
fn keeps_text(c: char) -> bool {
    if matches!(c, '\n' | '\t' | '\r') {
        return true;
    }
    !(c.is_control()
        || matches!(
            c,
            '\u{200e}'
                | '\u{200f}'
                | '\u{202a}'..='\u{202e}'
                | '\u{2066}'..='\u{2069}'
                | '\u{061c}'
                | '\u{200b}'
                | '\u{feff}'
                | '\u{2028}'
                | '\u{2029}'
        ))
}

/// The format characters (Unicode Cf), and the letters that are blank.
fn is_invisible(c: char) -> bool {
    matches!(
        c,
        '\u{00ad}'
            | '\u{0600}'..='\u{0605}'
            | '\u{061c}'
            | '\u{06dd}'
            | '\u{070f}'
            | '\u{0890}'
            | '\u{0891}'
            | '\u{08e2}'
            | '\u{115f}'
            | '\u{1160}'
            | '\u{180e}'
            | '\u{200b}'..='\u{200f}'
            | '\u{202a}'..='\u{202e}'
            | '\u{2060}'..='\u{2064}'
            | '\u{2066}'..='\u{206f}'
            | '\u{2800}'
            | '\u{3164}'
            | '\u{feff}'
            | '\u{ffa0}'
            | '\u{fff9}'..='\u{fffb}'
            | '\u{110bd}'
            | '\u{110cd}'
            | '\u{13430}'..='\u{1343f}'
            | '\u{1bca0}'..='\u{1bca3}'
            | '\u{1d173}'..='\u{1d17a}'
            | '\u{e0001}'
            | '\u{e0020}'..='\u{e007f}'
    )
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

/// Whether a host in an address is this machine's or a private network's, in any spelling. A name that has to be looked
/// up is not: check what it resolves to with `is_non_public_resolved`.
pub(crate) fn is_non_public_host(host: &str) -> bool {
    let name = host.trim_matches(['[', ']']).to_lowercase();
    let name = name.trim_end_matches('.');
    if name.is_empty() || name == "localhost" {
        return true;
    }
    if let Ok(address) = name.parse::<Ipv4Addr>() {
        return is_non_public_v4(address);
    }
    // The other spellings of an IPv4 address: 0x7f.1, 2130706433, 127.0.0.01.
    if name.split('.').all(is_ipv4_number) {
        return true;
    }
    let literal = name.split('%').next().unwrap_or(name);
    literal.parse::<Ipv6Addr>().is_ok_and(is_non_public_v6)
}

/// The same for what a host name resolved to. VPNs that answer DNS with made-up addresses take them from
/// 198.18.0.0/15, so those may be used here.
pub(crate) fn is_non_public_resolved(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(address) => {
            !matches!(address.octets(), [198, 18 | 19, ..]) && is_non_public_v4(address)
        }
        IpAddr::V6(address) => is_non_public_v6(address),
    }
}

fn is_ipv4_number(part: &str) -> bool {
    match part.strip_prefix("0x") {
        Some(hex) => !hex.is_empty() && hex.bytes().all(|b| b.is_ascii_hexdigit()),
        None => !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()),
    }
}

fn is_non_public_v4(address: Ipv4Addr) -> bool {
    matches!(
        address.octets(),
        [0 | 10 | 127 | 224..=255, ..]
            | [100, 64..=127, ..]
            | [169, 254, ..]
            | [172, 16..=31, ..]
            | [192, 168, ..]
            | [192, 0, 0 | 2, _]
            | [192, 88, 99, _]
            | [198, 18 | 19, ..]
            | [198, 51, 100, _]
            | [203, 0, 113, _]
    )
}

/// IANA's special-purpose blocks and the old site-local one.
const NON_GLOBAL_V6: [(Ipv6Addr, u32); 8] = [
    (Ipv6Addr::new(0xfec0, 0, 0, 0, 0, 0, 0, 0), 10),
    (Ipv6Addr::new(0x100, 0, 0, 0, 0, 0, 0, 0), 64),
    (Ipv6Addr::new(0x100, 0, 0, 1, 0, 0, 0, 0), 64),
    (Ipv6Addr::new(0x3fff, 0, 0, 0, 0, 0, 0, 0), 20),
    (Ipv6Addr::new(0x5f00, 0, 0, 0, 0, 0, 0, 0), 16),
    (Ipv6Addr::new(0x64, 0xff9b, 1, 0, 0, 0, 0, 0), 48),
    (Ipv6Addr::new(0x2001, 0xdb8, 0, 0, 0, 0, 0, 0), 32),
    (Ipv6Addr::new(0x2001, 0, 0, 0, 0, 0, 0, 0), 23),
];

/// What is global inside them. Teredo (the first) is judged by the IPv4 addresses in it.
const GLOBAL_V6_EXCEPTIONS: [(Ipv6Addr, u32); 8] = [
    (Ipv6Addr::new(0x2001, 0, 0, 0, 0, 0, 0, 0), 32),
    (Ipv6Addr::new(0x2001, 1, 0, 0, 0, 0, 0, 1), 128),
    (Ipv6Addr::new(0x2001, 1, 0, 0, 0, 0, 0, 2), 128),
    (Ipv6Addr::new(0x2001, 1, 0, 0, 0, 0, 0, 3), 128),
    (Ipv6Addr::new(0x2001, 3, 0, 0, 0, 0, 0, 0), 32),
    (Ipv6Addr::new(0x2001, 4, 0x112, 0, 0, 0, 0, 0), 48),
    (Ipv6Addr::new(0x2001, 0x20, 0, 0, 0, 0, 0, 0), 28),
    (Ipv6Addr::new(0x2001, 0x30, 0, 0, 0, 0, 0, 0), 28),
];

fn is_in(address: Ipv6Addr, blocks: &[(Ipv6Addr, u32)]) -> bool {
    blocks.iter().any(|(block, length)| {
        let mask = u128::MAX << (128 - length);
        address.to_bits() & mask == block.to_bits() & mask
    })
}

fn is_non_public_v6(address: Ipv6Addr) -> bool {
    if is_in(address, &NON_GLOBAL_V6) && !is_in(address, &GLOBAL_V6_EXCEPTIONS) {
        return true;
    }
    if address.is_unspecified() || address.is_loopback() {
        return true;
    }
    let v4 = |high: u16, low: u16| {
        is_non_public_v4(Ipv4Addr::from_bits(u32::from(high) << 16 | u32::from(low)))
    };
    match address.segments() {
        // IPv4 mapped, translatable, translated (NAT64) and compatible.
        [0, 0, 0, 0, 0, 0xffff, high, low]
        | [0, 0, 0, 0, 0xffff, 0, high, low]
        | [0x64, 0xff9b, 0, 0, 0, 0, high, low]
        | [0, 0, 0, 0, 0, 0, high, low] => v4(high, low),
        // Multicast, unique local and link local.
        [0xff00..=0xffff, ..] | [0xfc00..=0xfdff, ..] | [0xfe80..=0xfebf, ..] => true,
        // 6to4.
        [0x2002, high, low, ..] => v4(high, low),
        // Teredo: its server, and its client with every bit inverted.
        [0x2001, 0, server_high, server_low, _, _, high, low] => {
            v4(server_high, server_low) || v4(!high, !low)
        }
        _ => false,
    }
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
    fn special_purpose_addresses_are_not_public() {
        let refused = "0.0.0.0 10.0.0.5 100.64.0.1 100.127.255.255 127.0.0.1 169.254.169.254 172.16.0.1 \
            172.31.255.255 192.0.0.1 192.0.2.1 192.88.99.1 192.168.1.10 198.51.100.255 203.0.113.1 224.0.0.1 \
            255.255.255.255 :: ::1 ::ffff:10.0.0.1 ::ffff:0:10.0.0.1 64:ff9b::10.0.0.1 64:ff9b:1::1 ::10.0.0.1 \
            ff02::1 2002:7f00:1:: 2001:0:a00:1:: 2001:0:808:808:0:0:f5ff:fffe fc00::1 fdff::1 fe80::1 fec0::1 \
            100::1 100:0:0:1::1 3fff::1 5f00::1 2001:db8::1 2001:2::1";
        for text in refused.split_whitespace() {
            let address: IpAddr = text.parse().expect("an address");
            assert!(is_non_public_resolved(address), "{text}");
            assert!(is_non_public_host(text), "{text}");
        }
        let allowed = "8.8.8.8 93.184.216.34 100.128.0.1 172.32.0.1 192.0.1.1 198.17.0.1 198.20.0.1 \
            2001:4860:4860::8888 ::ffff:8.8.8.8 64:ff9b::8.8.8.8 2002:808:808:: 2001:1::1 2001:3::1 2001:4:112::1 \
            2001:20::1 2001:0:808:808:0:0:f7f7:f7f7";
        for text in allowed.split_whitespace() {
            let address: IpAddr = text.parse().expect("an address");
            assert!(!is_non_public_resolved(address), "{text}");
            assert!(!is_non_public_host(text), "{text}");
        }
        assert!(is_non_public_host("[fe80::1%en0]"));
        assert!(!is_non_public_host("example.com"));
    }

    #[test]
    fn made_up_addresses_of_vpns_may_be_resolved_to_but_not_named() {
        for address in ["198.18.0.0", "198.18.0.1", "198.19.255.255"] {
            assert!(!is_non_public_resolved(address.parse().expect("address")));
            assert!(is_non_public_host(address));
        }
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
