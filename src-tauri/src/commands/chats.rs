// SPDX-License-Identifier: AGPL-3.0-only
//! The chat list: windows, pins, mutes, archive. Every command names the scope or the subscription it is for, so one that
//! comes after a switch of accounts is refused instead of reaching the next account. See docs/chats.md.

pub use pc_domain::api::chats::*;

pc_domain::chats_api!(table_commands $);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../chats/command_tests.rs"]
pub(super) mod command_tests;
