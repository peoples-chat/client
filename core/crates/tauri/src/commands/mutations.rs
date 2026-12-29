// SPDX-License-Identifier: AGPL-3.0-only
//! Edits, deletions, reactions and disappearing messages. Every command names the scope it is for, as those in messages.rs
//! do. See docs/mutations.md.

pub use pc_domain::api::mutations::*;

pc_domain::mutations_api!(table_commands $);
