// SPDX-License-Identifier: AGPL-3.0-only
//! People: directory, profiles, follows, avatars. See docs/people.md.

pub use pc_domain::api::people::*;

pc_domain::people_api!(table_commands $);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../people/command_tests.rs"]
mod command_tests;
