// SPDX-License-Identifier: AGPL-3.0-only
//! One-time invite links: the inviter makes, lists and turns them off; the joiner's app sends the token after starting
//! the direct chat. Accepting is not a command: `invites::follow` does it and tells `inviteJoined`.

pub use pc_domain::api::invites::*;

pc_domain::invites_api!(table_commands $);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../invites/command_tests.rs"]
pub(crate) mod command_tests;
