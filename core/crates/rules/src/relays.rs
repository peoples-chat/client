// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupModel.swift (AccountSetupInput) and
// whitenoise-ios/Shared/AppContainerConfig.swift (RelayURL)
//! Which addresses may be published as a relay's, or searched, and how one is shown.

use url::Url;

use crate::{chars::is_format, hosts::is_non_public_host};

/// MDK caps a selection at this many addresses.
pub const MAX_RELAYS: usize = 16;
const MAX_RELAY_BYTES: usize = 2048;
/// An address as a line of text.
const SHOWN_LENGTH: usize = 512;

/// The address as it is compared and proposed. `None` for one that is not a public relay's.
pub fn normalized_relay(address: &str) -> Option<String> {
    if address.len() > MAX_RELAY_BYTES
        || address
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || is_format(c))
    {
        return None;
    }
    // As it is written: an URL respells an unusual spelling of an IPv4 address, and adds a path.
    let rest = address
        .get(..6)
        .filter(|scheme| scheme.eq_ignore_ascii_case("wss://"))
        .map(|_| &address[6..])?;
    let end = rest.find(['/', '?', '#', '\\']).unwrap_or(rest.len());
    let (authority, after) = rest.split_at(end);
    let host = without_port(authority);
    if host.is_empty() || (!host.starts_with('[') && is_non_public_host(host)) {
        return None;
    }
    let url = Url::parse(address).ok()?;
    let hostname = url.host_str()?;
    if !url.username().is_empty() || url.password().is_some() || is_non_public_host(hostname) {
        return None;
    }
    let port = &authority[host.len()..];
    let path = if after.starts_with(['/', '\\']) {
        url.path()
    } else {
        ""
    };
    let search = url
        .query()
        .filter(|query| !query.is_empty())
        .map(|query| format!("?{query}"))
        .unwrap_or_default();
    Some(format!("wss://{hostname}{port}{path}{search}"))
}

/// The authority without a port as it is written, digits or none after the colon.
fn without_port(authority: &str) -> &str {
    let digits = authority.trim_end_matches(|c: char| c.is_ascii_digit());
    digits.strip_suffix(':').unwrap_or(authority)
}

/// What was typed, with space around it. Not two addresses.
pub fn entered_relay(text: &str) -> Option<String> {
    normalized_relay(text.trim())
}

/// Without what is the same address again. `None` when there are too many, or one of them is no relay's.
pub fn normalized_relays(addresses: &[String]) -> Option<Vec<String>> {
    if addresses.len() > MAX_RELAYS {
        return None;
    }
    let mut all: Vec<String> = Vec::with_capacity(addresses.len());
    for address in addresses {
        let normalized = normalized_relay(address)?;
        if !all.contains(&normalized) {
            all.push(normalized);
        }
    }
    Some(all)
}

/// Its host, for a relay's address.
pub fn relay_name(address: &str) -> Option<String> {
    let normalized = normalized_relay(address)?;
    Url::parse(&normalized).ok()?.host_str().map(str::to_owned)
}

/// As text: addresses come from relays, and nobody checked them. `None` when nothing of it can be shown.
pub fn shown_address(address: &str) -> Option<String> {
    plain_line(address, SHOWN_LENGTH)
}

/// At most `max` characters of one line, without control and format characters or line breaks. Cut, it ends in "…".
pub fn plain_line(raw: &str, max: usize) -> Option<String> {
    let kept: String = raw
        .chars()
        .take(max)
        .filter(|&c| !(c.is_control() || is_format(c) || matches!(c, '\u{2028}' | '\u{2029}')))
        .collect();
    let line = kept.trim();
    if line.is_empty() {
        return None;
    }
    Some(if raw.chars().nth(max).is_some() {
        format!("{line}…")
    } else {
        line.to_owned()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn accepts(address: &str) -> bool {
        normalized_relay(address).is_some()
    }

    #[test]
    fn an_address_is_compared_without_its_case_its_fragment_and_the_space_around_it() {
        let normal = |address: &str| normalized_relay(address);
        assert_eq!(
            entered_relay("  WSS://Relay.Example.COM \n").as_deref(),
            Some("wss://relay.example.com")
        );
        assert_eq!(
            normal("wss://relay.example.com#part").as_deref(),
            Some("wss://relay.example.com")
        );
        assert_eq!(
            normal("wss://relay.example.com/Path?Q=1").as_deref(),
            Some("wss://relay.example.com/Path?Q=1")
        );
        assert_eq!(
            normal("wss://relay.example.com:7777/").as_deref(),
            Some("wss://relay.example.com:7777/")
        );
        assert_eq!(
            normal("wss://relay.example.com?q").as_deref(),
            Some("wss://relay.example.com?q")
        );
        assert_eq!(entered_relay("relay.example.com"), None);
        assert_eq!(entered_relay(""), None);
    }

    #[test]
    fn an_address_is_listed_once_among_sixteen_at_most() {
        let list = |addresses: &[&str]| {
            normalized_relays(
                &addresses
                    .iter()
                    .map(|it| (*it).to_owned())
                    .collect::<Vec<_>>(),
            )
        };
        assert_eq!(
            list(&["wss://a.example", "WSS://A.example"]),
            Some(vec!["wss://a.example".to_owned()])
        );
        assert_eq!(list(&["wss://a.example", "ws://b.example"]), None);
        assert_eq!(list(&["wss://a.example"; 17]), None);
    }

    #[test]
    fn nothing_is_taken_that_cannot_be_shown_for_what_it_is() {
        assert!(accepts("wss://safe.example"));
        for unsafe_one in [
            "ws://relay.example",
            "https://relay.example",
            "wss://user@relay.example",
            "wss://user:password@relay.example.com",
            "wss://127.0.0.1",
            "wss://[::1]",
            "wss://localhost",
            "wss://relay.example/\u{202E}host",
            "wss://relay.example/\n",
            "wss://one.example.com\nwss://two.example.com",
            "wss://one.example.com/path wss://two.example.com",
        ] {
            assert!(!accepts(unsafe_one), "{unsafe_one}");
        }
    }

    #[test]
    fn a_relay_at_a_public_ipv6_address_is_taken_and_at_no_other_one() {
        for host in [
            "2606:4700:4700::1111",
            "2606:4700:4700:0:0:0:0:1111",
            "2A00:1450:4001:800::200e",
            "::ffff:8.8.8.8",
            "::8.8.8.8",
            "::ffff:0:8.8.8.8",
            "64:ff9b::8.8.8.8",
            "2002:808:808::1",
            "2001:0:808:808::f7f7:f7f7",
            "2001:1::1",
            "2001:3::1",
            "2001:4:112::1",
            "2001:20::1",
            "2001:30::1",
            "2001:200::1",
        ] {
            assert!(accepts(&format!("wss://[{host}]")), "{host}");
            assert!(accepts(&format!("wss://[{host}]:7777/path")), "{host}");
        }
        for host in [
            "::",
            "::1",
            "0:0:0:0:0:0:0:1",
            "::ffff:127.0.0.1",
            "::ffff:c0a8:1",
            "::10.0.0.1",
            "::ffff:0:10.0.0.1",
            "64:ff9b::192.168.0.1",
            "64:ff9b:1::1",
            "2002:7f00:1::",
            "2001:0:7f00:1::f7f7:f7f7",
            "2001:0:808:808::80ff:fffe",
            "2001:1::4",
            "2001:db8::1",
            "2001:100::1",
            "3fff::1",
            "5f00::1",
            "100::1",
            "100:0:0:1::1",
            "fc00::1",
            "fd12:3456::1",
            "fe80::1",
            "febf::1",
            "fec0::1",
            "ff02::1",
            "fe80::1%25en0",
            "not an address",
        ] {
            assert!(!accepts(&format!("wss://[{host}]")), "{host}");
        }
        assert!(!accepts("wss://[2606:4700:4700::1111"));
        assert!(!accepts("wss://user@[2606:4700:4700::1111]"));
        // Nor an IPv4 address in a spelling that hides it, be it a public one.
        for host in ["134744072", "0x8.8.8.8", "010.0.0.1", "0x7f.1"] {
            assert!(!accepts(&format!("wss://{host}")), "{host}");
        }
        for address in [
            "wss:relay.example",
            "wss:///relay.example",
            "wss://",
            "wss://\\relay.example",
        ] {
            assert!(!accepts(address), "{address}");
        }
    }

    #[test]
    fn an_address_is_of_at_most_2048_bytes() {
        let start = "wss://relay.example/";
        let padded = |fill: &str, count: usize| format!("{start}{}", fill.repeat(count));
        assert!(accepts(&padded("a", 2048 - start.len())));
        assert!(!accepts(&padded("a", 2049 - start.len())));
        // Bytes, not characters.
        assert!(accepts(&padded("é", (2048 - start.len()) / 2)));
        assert!(!accepts(&padded("é", (2048 - start.len()) / 2 + 1)));
        assert!(!accepts(&format!("wss://{}", "a".repeat(2048))));
    }

    #[test]
    fn a_relay_is_named_by_its_host_and_shown_as_one_plain_line() {
        assert_eq!(
            relay_name("WSS://Relay.Example.com:7777/path").as_deref(),
            Some("relay.example.com")
        );
        assert_eq!(relay_name("ws://relay.example.com"), None);
        assert_eq!(
            shown_address("wss://relay.example/\u{202E}path\n").as_deref(),
            Some("wss://relay.example/path")
        );
        assert_eq!(shown_address("\u{200B} "), None);
        assert_eq!(plain_line("abcdef", 3).as_deref(), Some("abc…"));
        assert_eq!(plain_line("abc", 3).as_deref(), Some("abc"));
    }
}
