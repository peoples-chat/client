// SPDX-License-Identifier: AGPL-3.0-only
//! The background connection is the core's: core/crates/domain/src/api/background.rs. See
//! plugins/background/README.md.

pub use pc_domain::api::background::*;

pc_domain::background_api!(table_commands $);
