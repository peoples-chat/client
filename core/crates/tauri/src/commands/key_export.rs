// SPDX-License-Identifier: AGPL-3.0-only
//! The account key as a file and on the clipboard is the core's: core/crates/domain/src/api/key_export.rs. See
//! docs/key-export.md.

pub use pc_domain::api::key_export::*;

pc_domain::key_export_api!(table_commands $);
