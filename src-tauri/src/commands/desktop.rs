// SPDX-License-Identifier: AGPL-3.0-only
//! The computer's integration is the core's: core/crates/domain/src/api/desktop.rs. See docs/desktop.md.

pub use pc_domain::api::desktop::*;

pc_domain::desktop_api!(table_commands $);
