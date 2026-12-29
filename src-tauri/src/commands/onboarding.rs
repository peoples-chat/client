// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/onboarding.rs
//! Importing a key, and the account setup check. See docs/account-setup.md.

pub use pc_domain::api::onboarding::*;

pc_domain::onboarding_api!(table_commands $);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../onboarding/command_tests.rs"]
mod command_tests;
