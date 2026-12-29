// SPDX-License-Identifier: AGPL-3.0-only
//! The active account's scope, and what all subscriptions have in common. Each area opens its own. See
//! docs/subscriptions.md.

pub use pc_domain::api::subscriptions::*;

pc_domain::subscriptions_api!(table_commands $);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../scope/command_tests.rs"]
mod command_tests;
