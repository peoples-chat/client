// SPDX-License-Identifier: AGPL-3.0-only
//! Blocking, reports, notices and the diagnostics consent. Commands about an account name the scope they are for, as those in
//! messages.rs do. See docs/safety.md.

pub use pc_domain::api::safety::*;

pc_domain::safety_api!(table_commands $);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../safety/command_tests.rs"]
mod command_tests;
