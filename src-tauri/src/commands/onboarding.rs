// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/onboarding.rs
//! Importing a key, and the account setup check. See docs/account-setup.md.

pub use pc_domain::api::onboarding::*;

use crate::onboarding;

/// The clipboard's generation at a paste of a private key (`SensitiveClipboard.capture`); none where the system does not
/// count the clipboard's changes. The clipboard's text is not read.
#[tauri::command]
#[specta::specta]
pub fn pasted_key_generation() -> Option<u32> {
    onboarding::clipboard::system_generation()
}

/// Takes a pasted private key off the clipboard once it was used, when the clipboard has not changed since the paste
/// (`SensitiveClipboard.clear(matching:)`). True when it was cleared.
#[tauri::command]
#[specta::specta]
pub fn clear_pasted_key(generation: u32) -> bool {
    onboarding::clipboard::clear_system(generation)
}

pc_domain::onboarding_api!(table_commands $ [
    pasted_key_generation,
    table open_protected_key,
    clear_pasted_key,
    table list_onboarding,
    table begin_onboarding,
    table onboarding_snapshot,
    table onboarding_recovery_required,
    table open_onboarding,
    table advance_onboarding,
    table run_onboarding,
    table retry_onboarding_step,
    table continue_onboarding_without,
    table set_onboarding_discovery_relays,
    table search_onboarding_default_relays,
    table propose_onboarding_recommended_relays,
    table propose_onboarding_relays,
    table propose_onboarding_relay_repair,
    table propose_onboarding_profile,
    table propose_onboarding_follows,
    table use_onboarding_recommended_relays,
    table save_onboarding_profile,
    table approve_onboarding_repair,
    table cancel_onboarding_repair,
    table acknowledge_onboarding_single_device,
    table cancel_onboarding,
    table recover_onboarding,
]);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../onboarding/command_tests.rs"]
mod command_tests;
