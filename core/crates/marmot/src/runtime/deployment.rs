// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/Shared/AppContainerConfig.swift and whitenoise-mac/whitenoise-mac/Core/MarmotClient.swift
//! Our deployment: every service and identifier the app relies on. Change them here only.

use marmot_app::{MarmotDeployment, MarmotServiceEndpoints, RelayEventLimit};
use serde::Serialize;
use specta::Type;

/// The relays the relay plane starts with, and the inbox (kind 10050) list of a new account.
pub const INBOX_RELAYS: [&str; 3] = [
    "wss://relay.us.whitenoise.chat",
    "wss://relay.eu.whitenoise.chat",
    "wss://relay.peoples.chat",
];

/// The relay a push server reads from when the build names none of the inbox relays: ours. White Noise takes the first
/// of its seed relays, which here is one of White Noise's.
pub const PUSH_RELAY_HINT: &str = "wss://relay.peoples.chat";

/// The NIP-65 (kind 10002) list of a new account, and the default of a relay repair. The White Noise relays accept only
/// the event kinds White Noise needs, so other Nostr clients need the general-purpose ones.
pub const ACCOUNT_RELAYS: [&str; 6] = [
    "wss://relay.us.whitenoise.chat",
    "wss://relay.eu.whitenoise.chat",
    "wss://nos.lol",
    "wss://relay.primal.net",
    "wss://whitenoise.nostrdev.com",
    "wss://relay.peoples.chat",
];

/// Relays that carry the ephemeral events of a handover between two devices (device linking, kind 24910), besides the
/// runtime's and the account's. Tried on 10 December 2026 with a throwaway key and one ephemeral event each (#463):
/// nos.lol and relay.primal.net accepted kind 24910; relay.us.whitenoise.chat, relay.eu.whitenoise.chat,
/// whitenoise.nostrdev.com and relay.peoples.chat refused it ("blocked: …"). See docs/device-linking-protocol.md 6.14.
/// The device that shows a code names the first two in it, so a device with another list meets it on these.
pub const RENDEZVOUS_RELAYS: [&str; 2] = ["wss://nos.lol", "wss://relay.primal.net"];

/// Where account setup also looks for an account's relay list and profile.
const DISCOVERY_RELAYS: [&str; 5] = [
    "wss://purplepag.es",
    "wss://relay.vertexlab.io",
    "wss://nos.lol",
    "wss://relay.ditto.pub",
    "wss://relay.primal.net",
];

/// Blossom servers written into a new group's encrypted-media component.
const MEDIA_SERVERS: [&str; 2] = ["https://blossom.divine.video", "https://blossom.ditto.pub"];

/// Group state names no server for the group image, so every app sharing a group must use the same one.
const GROUP_IMAGE_SERVER: &str = "https://blossom.divine.video";

const PROFILE_IMAGE_SERVER: &str = "https://blossom.primal.net";

/// What the White Noise relays accept at most; their NIP-11 documents do not say.
const WHITE_NOISE_RELAY_MAX_EVENT_BYTES: u64 = 2 * 1024 * 1024;
const WHITE_NOISE_RELAYS: [&str; 2] = [
    "wss://relay.us.whitenoise.chat",
    "wss://relay.eu.whitenoise.chat",
];

/// The app's id on every platform, as in tauri.conf.json. Its data folder on a computer is named after it.
pub const APP_ID: &str = "dk.alexandra.peoples.chat";

/// Where the platform keychain keeps account secrets. Changing it strands the secrets of existing installs, unless the
/// old name is still read, as `legacy_id.rs` does for the one before #1041.
pub const KEYCHAIN_SERVICE: &str = APP_ID;

/// The public label on our KeyPackages, and with the platform, on the account's Devices list.
pub const CLIENT_NAME: &str = "peoples.chat";

/// This device's platform on the account's Devices list.
pub const DEVICE_PLATFORM: &str = if cfg!(target_os = "ios") {
    "iOS"
} else if cfg!(target_os = "android") {
    "Android"
} else if cfg!(target_os = "macos") {
    "macOS"
} else if cfg!(target_os = "windows") {
    "Windows"
} else {
    "Linux"
};

/// MDK's neutral deployment with our services. What is not named here stays unset: operated recovery relays, the Open
/// Ranking search tier and the moderation inbox.
pub fn deployment() -> MarmotDeployment {
    MarmotDeployment {
        discovery_indexer_relays: owned(&DISCOVERY_RELAYS),
        new_group_media_endpoints: owned(&MEDIA_SERVERS),
        group_image_endpoint: Some(GROUP_IMAGE_SERVER.to_owned()),
        profile_image_endpoint: Some(PROFILE_IMAGE_SERVER.to_owned()),
        keychain_service: KEYCHAIN_SERVICE.to_owned(),
        relay_event_limits: WHITE_NOISE_RELAYS
            .iter()
            .map(|relay| RelayEventLimit {
                relay: (*relay).to_owned(),
                max_event_bytes: WHITE_NOISE_RELAY_MAX_EVENT_BYTES,
            })
            .collect(),
        ..MarmotDeployment::neutral()
    }
}

/// No telemetry or analytics destination, whatever MDK's build environment named.
pub fn service_endpoints() -> MarmotServiceEndpoints {
    MarmotServiceEndpoints {
        product_analytics_events_endpoint: None,
        relay_telemetry_otlp_endpoint: None,
    }
}

/// The relays the runtime starts with.
pub fn runtime_relays() -> Vec<String> {
    owned(&INBOX_RELAYS)
}

/// The relays a handover uses besides the runtime's and the account's.
pub fn rendezvous_relays() -> Vec<String> {
    owned(&RENDEZVOUS_RELAYS)
}

/// The NIP-65 default for a runtime started with `runtime_relays`. A custom (development or test) set is used as given.
pub fn account_relays(runtime_relays: &[String]) -> Vec<String> {
    if runtime_relays == INBOX_RELAYS {
        owned(&ACCOUNT_RELAYS)
    } else {
        runtime_relays.to_vec()
    }
}

// A media server of the deployment and what it is used for, as the network settings show it. Not a doc comment: the
// TypeScript type has none, and the bindings do not change in a move.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MediaServer {
    pub url: String,
    /// Written into new groups: their photos, videos and files go there.
    pub chat_media: bool,
    /// Where group pictures go.
    pub group_pictures: bool,
    /// Where profile pictures go.
    pub profile_pictures: bool,
}

/// The Blossom servers `deployment` names, each once, with what each is for (Relays and servers, "Other servers").
pub fn media_servers() -> Vec<MediaServer> {
    let mut servers: Vec<MediaServer> = Vec::new();
    for url in MEDIA_SERVERS {
        media_server(&mut servers, url).chat_media = true;
    }
    media_server(&mut servers, GROUP_IMAGE_SERVER).group_pictures = true;
    media_server(&mut servers, PROFILE_IMAGE_SERVER).profile_pictures = true;
    servers
}

/// The entry of `url`, added at the end when it has none.
fn media_server<'a>(servers: &'a mut Vec<MediaServer>, url: &str) -> &'a mut MediaServer {
    let index = match servers.iter().position(|server| server.url == url) {
        Some(index) => index,
        None => {
            servers.push(MediaServer {
                url: url.to_owned(),
                chat_media: false,
                group_pictures: false,
                profile_pictures: false,
            });
            servers.len() - 1
        }
    };
    &mut servers[index]
}

fn owned(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| (*value).to_owned()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn services_match_the_white_noise_apps_where_they_must() {
        let ours = deployment();
        let white_noise = MarmotDeployment::white_noise();
        assert_eq!(
            ours.discovery_indexer_relays,
            white_noise.discovery_indexer_relays
        );
        assert_eq!(
            ours.new_group_media_endpoints,
            white_noise.new_group_media_endpoints
        );
        assert_eq!(ours.group_image_endpoint, white_noise.group_image_endpoint);
        assert_eq!(
            ours.profile_image_endpoint,
            white_noise.profile_image_endpoint
        );
        for limit in &white_noise.relay_event_limits {
            assert!(ours.relay_event_limits.contains(limit));
        }
    }

    #[test]
    fn secrets_and_reports_are_not_shared_with_white_noise() {
        let ours = deployment();
        assert_eq!(ours.keychain_service, "dk.alexandra.peoples.chat");
        assert_eq!(ours.moderation_label_namespace, None);
        assert_eq!(ours.open_ranking, None);
        assert!(ours.recovery_operated_relays.is_empty());
    }

    #[test]
    fn mdk_keeps_every_value() {
        assert_eq!(deployment().normalize(), deployment());
        assert!(CLIENT_NAME.len() <= 64 && DEVICE_PLATFORM.len() <= 64);
    }

    #[test]
    fn no_exporter_has_a_destination() {
        assert_eq!(service_endpoints(), MarmotServiceEndpoints::default());
        // #1021: the app offers no sharing, so nothing may be sent even if the device once said yes.
        let MarmotServiceEndpoints {
            product_analytics_events_endpoint,
            relay_telemetry_otlp_endpoint,
        } = service_endpoints();
        assert_eq!(product_analytics_events_endpoint, None);
        assert_eq!(relay_telemetry_otlp_endpoint, None);
    }

    #[test]
    fn account_relays_include_every_inbox_relay() {
        for relay in INBOX_RELAYS {
            assert!(ACCOUNT_RELAYS.contains(&relay));
        }
    }

    /// #463: the relays that took kind 24910 on 10 December 2026, none that refused it, and each one a code can name.
    #[test]
    fn rendezvous_relays_are_those_that_carried_the_handover() {
        assert_eq!(
            rendezvous_relays(),
            ["wss://nos.lol", "wss://relay.primal.net"]
        );
        for refused in [
            "wss://relay.us.whitenoise.chat",
            "wss://relay.eu.whitenoise.chat",
            "wss://whitenoise.nostrdev.com",
            "wss://relay.peoples.chat",
        ] {
            assert!(!RENDEZVOUS_RELAYS.contains(&refused), "{refused}");
        }
        assert_eq!(
            crate::runtime::RuntimeConfig::production().rendezvous_relays,
            rendezvous_relays()
        );
    }

    #[test]
    fn media_servers_are_the_deployments_each_once_with_their_uses() {
        let servers = media_servers();
        let urls: Vec<&str> = servers.iter().map(|server| server.url.as_str()).collect();
        assert_eq!(
            urls,
            [
                "https://blossom.divine.video",
                "https://blossom.ditto.pub",
                "https://blossom.primal.net"
            ]
        );
        let divine = &servers[0];
        assert!(divine.chat_media && divine.group_pictures && !divine.profile_pictures);
        let ditto = &servers[1];
        assert!(ditto.chat_media && !ditto.group_pictures && !ditto.profile_pictures);
        let primal = &servers[2];
        assert!(!primal.chat_media && !primal.group_pictures && primal.profile_pictures);
        // Every server the deployment hands MDK is shown.
        let ours = deployment();
        for url in ours
            .new_group_media_endpoints
            .iter()
            .chain(&ours.group_image_endpoint)
            .chain(&ours.profile_image_endpoint)
        {
            assert!(urls.contains(&url.as_str()), "{url}");
        }
    }

    #[test]
    fn a_custom_runtime_relay_set_is_used_as_given() {
        assert_eq!(account_relays(&runtime_relays()), ACCOUNT_RELAYS);
        let custom = vec!["ws://127.0.0.1:7777".to_owned()];
        assert_eq!(account_relays(&custom), custom);
        assert!(account_relays(&[]).is_empty());
    }
}
