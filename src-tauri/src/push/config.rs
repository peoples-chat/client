// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/Shared/AppContainerConfig.swift (NativePushServerConfig, RelayURL) and
// whitenoise-ios/whitenoise-ios/Core/NotificationCoordinator.swift (NativePushRelayHintPolicy)
//! The push server this build registers with. Without one, push is off.

use std::net::IpAddr;

use tauri::Url;

use crate::runtime::deployment::{INBOX_RELAYS, PUSH_RELAY_HINT};

const MAX_RELAY_URL_BYTES: usize = 2048;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PushServerConfig {
    pub server_pubkey_hex: String,
    /// The relay the server reads what senders leave for it.
    pub relay_hint: String,
}

impl PushServerConfig {
    /// What the build was given. `scripts/build.ts` sets both, with the feature `push`; other builds have none.
    pub(super) fn of_build() -> Option<Self> {
        Self::from_raw(
            option_env!("PC_PUSH_SERVER_PUBKEY_HEX"),
            option_env!("PC_PUSH_RELAY_HINT"),
        )
    }

    /// A key that is not 32 bytes of hex is as good as none: MDK would refuse it only when a device registers.
    fn from_raw(pubkey: Option<&str>, relay_hint: Option<&str>) -> Option<Self> {
        let pubkey = pubkey?.trim().to_ascii_lowercase();
        if pubkey.len() != 64 || !pubkey.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return None;
        }
        Some(Self {
            server_pubkey_hex: pubkey,
            relay_hint: allowed_relay_hint(relay_hint, &INBOX_RELAYS, PUSH_RELAY_HINT),
        })
    }
}

/// The hint if it is one of our relays, or else the default.
fn allowed_relay_hint(hint: Option<&str>, relays: &[&str], default: &str) -> String {
    hint.and_then(normalized_relay)
        .filter(|hint| {
            relays
                .iter()
                .any(|relay| normalized_relay(relay).as_ref() == Some(hint))
        })
        .or_else(|| normalized_relay(default))
        .unwrap_or_else(|| default.to_owned())
}

fn normalized_relay(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.is_empty() || raw.len() > MAX_RELAY_URL_BYTES {
        return None;
    }
    let mut url = Url::parse(raw).ok()?;
    let host = url.host_str()?.trim_matches(['[', ']']);
    let local = host.parse::<IpAddr>().is_ok_and(is_not_public) || host == "localhost";
    let credentials = !url.username().is_empty() || url.password().is_some();
    if url.scheme() != "wss" || local || credentials {
        return None;
    }
    url.set_fragment(None);
    let text = url.to_string();
    // The URL type writes an empty path as "/".
    let bare = url.path() == "/" && url.query().is_none() && !raw.ends_with('/');
    Some(if bare {
        text.trim_end_matches('/').to_owned()
    } else {
        text
    })
}

fn is_not_public(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.is_documentation()
                || (a == 100 && (64..128).contains(&b))
                || a == 0
                || a >= 240
        }
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => is_not_public(v4.into()),
            None => {
                v6.is_loopback()
                    || v6.is_unspecified()
                    || v6.is_multicast()
                    || v6.is_unique_local()
                    || v6.is_unicast_link_local()
            }
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PUBKEY: &str = "73a4996bd18de19f6ac5f6ad42f5f2671eba6e5b739ea9695f07b00b0693fc04";

    #[test]
    fn a_key_is_64_hex_characters_in_any_case() {
        let config = PushServerConfig::from_raw(
            Some(&format!("  {}  ", PUBKEY.to_uppercase())),
            Some(" WSS://relay.eu.whitenoise.chat "),
        )
        .expect("a config");
        assert_eq!(config.server_pubkey_hex, PUBKEY);
        assert_eq!(config.relay_hint, "wss://relay.eu.whitenoise.chat");
    }

    #[test]
    fn push_is_off_without_a_key_or_with_a_malformed_one() {
        let short = "a".repeat(63);
        let long = "a".repeat(65);
        let not_hex = "g".repeat(64);
        for pubkey in [
            None,
            Some(""),
            Some("   "),
            Some("not-hex"),
            Some(short.as_str()),
            Some(long.as_str()),
            Some(not_hex.as_str()),
        ] {
            assert_eq!(PushServerConfig::from_raw(pubkey, None), None, "{pubkey:?}");
        }
    }

    #[test]
    fn a_hint_that_is_missing_malformed_or_not_ours_is_our_relay() {
        for hint in [
            None,
            Some("   "),
            Some("https://relay.example"),
            Some("relay.example"),
            Some("wss://"),
            Some("ws://\n"),
            Some("not a relay"),
            Some("wss://unknown.example"),
        ] {
            let config = PushServerConfig::from_raw(Some(PUBKEY), hint).expect("a config");
            assert_eq!(config.relay_hint, "wss://relay.peoples.chat", "{hint:?}");
        }
    }

    #[test]
    fn the_default_hint_is_an_inbox_relay_and_each_inbox_relay_may_be_the_hint() {
        assert!(INBOX_RELAYS.contains(&PUSH_RELAY_HINT));
        for relay in INBOX_RELAYS {
            let config = PushServerConfig::from_raw(Some(PUBKEY), Some(relay)).expect("a config");
            assert_eq!(config.relay_hint, relay);
        }
    }

    #[test]
    fn relays_are_compared_in_one_form() {
        assert_eq!(
            allowed_relay_hint(
                Some(" WSS://Relay.Example/Nostr "),
                &[" wss://relay.other.example ", "WSS://Relay.Example/Nostr"],
                "wss://fallback.example",
            ),
            "wss://relay.example/Nostr"
        );
        assert_eq!(
            allowed_relay_hint(
                Some("wss://unknown.example"),
                &["wss://relay.example"],
                " WSS://Fallback.Example ",
            ),
            "wss://fallback.example"
        );
    }

    #[test]
    fn a_relay_is_encrypted_public_and_without_a_name_and_password() {
        assert_eq!(
            normalized_relay(" WSS://Relay.Example/Nostr?Token=ABC#part "),
            Some("wss://relay.example/Nostr?Token=ABC".to_owned())
        );
        let long = format!("wss://relay.example/{}", "a".repeat(MAX_RELAY_URL_BYTES));
        for refused in [
            "ws://relay.example",
            "wss://user@relay.example",
            "wss://user:password@relay.example",
            "wss://localhost",
            "wss://127.0.0.1",
            "wss://10.0.0.1",
            "wss://192.168.1.1:7777",
            "wss://100.64.0.1",
            "wss://[::1]",
            "wss://[fe80::1]",
            "wss://[fd00::1]",
            "wss://[::ffff:10.0.0.1]",
            long.as_str(),
        ] {
            assert_eq!(normalized_relay(refused), None, "{refused}");
        }
        assert!(normalized_relay("wss://8.8.8.8").is_some());
    }
}
