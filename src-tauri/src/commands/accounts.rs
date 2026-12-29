// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/account.rs (account lifecycle and keys)
//! Accounts: list, create, sign in and out, wipe, export keys. See docs/accounts.md.

pub use pc_domain::api::accounts::*;

pc_domain::accounts_api!(table_commands $);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../accounts/command_tests.rs"]
mod command_tests;
