// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/Shared/ContentSanitizer.swift (the address ranges)
//! Which hosts are this machine's or a private network's, so that nothing other people wrote makes the app ask them.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

/// Whether a host in an address is this machine's or a private network's, in any spelling. A name that has to be looked
/// up is not: check what it resolves to with `is_non_public_resolved`.
pub fn is_non_public_host(host: &str) -> bool {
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
pub fn is_non_public_resolved(address: IpAddr) -> bool {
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

pub fn is_non_public_v4(address: Ipv4Addr) -> bool {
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
}
