// SPDX-License-Identifier: AGPL-3.0-only
//! The accounts are the crate pc-domain's `identity::accounts`; this module names it again. The commands are in the
//! core's api/accounts.rs, and those by which an account leaves in commands/accounts.rs: they tell push and the
//! notifications. See docs/accounts.md.

pub use pc_domain::identity::accounts::*;
