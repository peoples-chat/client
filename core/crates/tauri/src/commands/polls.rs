// SPDX-License-Identifier: AGPL-3.0-only
//! Polls. Every command names the scope it is for, as those in messages.rs do. See docs/mutations.md.

pub use pc_domain::api::polls::*;

pc_domain::polls_api!(table_commands $);
