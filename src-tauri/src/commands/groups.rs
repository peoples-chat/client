// SPDX-License-Identifier: AGPL-3.0-only
//! Groups: create, members, admins, profile, picture, invitations. Every command names the scope it is for, so one that
//! comes after a switch of accounts is refused instead of reaching the next account. See docs/groups.md.

pub use pc_domain::api::groups::*;

pc_domain::groups_api!(table_commands $);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../groups/command_tests.rs"]
pub(crate) mod command_tests;
