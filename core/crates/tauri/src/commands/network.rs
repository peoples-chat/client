// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/relay.rs and account.rs (relay lists and key
// packages), and which relays to ask from whitenoise-mac/whitenoise-mac/Features/Settings/RelaySettingsViewModel.swift and
// KeyPackageSettingsViewModel.swift, and Models/MessengerModels.swift (RelaySettingsSnapshot.networkBootstrapRelays);
// the network's return from whitenoise-ios/whitenoise-ios/whitenoise_iosApp.swift (connectivityRestored).
//! Relays and key packages. Commands about an account name the scope they are for, as those in messages.rs do. See
//! docs/network.md.

pub use pc_domain::api::network::*;

pc_domain::network_api!(table_commands $);
