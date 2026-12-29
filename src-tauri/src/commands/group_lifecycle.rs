// SPDX-License-Identifier: AGPL-3.0-only
//! Leaving, ending and recovering groups. Every command names the scope it is for, as those in groups.rs do. A group whose
//! syncing stopped gets another attempt from `retry_group_convergence` in mutations.rs. See docs/group-lifecycle.md.

pub use pc_domain::api::group_lifecycle::*;

pc_domain::group_lifecycle_api!(table_commands $);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../groups/lifecycle/command_tests.rs"]
mod command_tests;
