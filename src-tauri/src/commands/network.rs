// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/relay.rs and account.rs (relay lists and key
// packages), and which relays to ask from whitenoise-mac/whitenoise-mac/Features/Settings/RelaySettingsViewModel.swift and
// KeyPackageSettingsViewModel.swift, and Models/MessengerModels.swift (RelaySettingsSnapshot.networkBootstrapRelays);
// the network's return from whitenoise-ios/whitenoise-ios/whitenoise_iosApp.swift (connectivityRestored).
//! Relays and key packages. Commands about an account name the scope they are for, as those in messages.rs do. See
//! docs/network.md.

use crate::{
    network::{OtherServers, PushServer},
    runtime::deployment,
};
pub use pc_domain::api::network::*;
use tauri::State;

/// The web view says the network came back: what was sent offline goes now, and the accounts are caught up. Where the
/// system tells of the network itself (Android), this does nothing. See docs/network.md.
#[tauri::command]
#[specta::specta]
pub fn connectivity_restored(core: State<'_, pc_domain::Core>) {
    if crate::plugins::background::web_view_tells_the_network() {
        core.connectivity().network_returned();
    }
}

/// The media servers and the push server of this build (Relays and servers, "Other servers"). They cannot be changed.
#[tauri::command]
#[specta::specta]
pub fn other_servers() -> OtherServers {
    OtherServers {
        media: deployment::media_servers(),
        push: crate::push::server_relay_of_build().map(|relay| PushServer { relay }),
    }
}

pc_domain::network_api!(table_commands $ [
    connectivity_restored,
    table retired_relay_hosts,
    table classify_relay_endpoints,
    table account_relay_lists,
    table default_relay_lists,
    other_servers,
    table set_account_nip65_relays,
    table set_account_inbox_relays,
    table relay_health,
    table account_relay_liveness,
    table open_relay_liveness,
    table reconnect_relay,
    table local_account_key_packages,
    table refresh_account_key_packages,
    table account_key_package_relay_events,
    table rotate_key_package,
    table republish_key_package,
    table delete_account_key_package,
]);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn other_servers_are_the_builds_media_servers_and_no_push_server_without_one() {
        let servers = other_servers();
        assert_eq!(servers.media, deployment::media_servers());
        // No build names a push server yet (docs/push.md).
        assert_eq!(servers.push, None);
    }
}
