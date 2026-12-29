// SPDX-License-Identifier: AGPL-3.0-only
//! Conversation windows. See docs/conversation.md.

pub use pc_domain::api::conversation::*;

pc_domain::conversation_api!(table_commands $);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../conversation/command_tests.rs"]
pub(crate) mod command_tests;
