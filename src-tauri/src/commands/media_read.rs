// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/attachment_access.rs, attachment_controls.rs
// and attachment_history.rs
//! Attachments: reading, downloads, history. The bytes go over the scheme `attachment`, see media/read/serve.rs. Every
//! command names the scope it is for, as those in messages.rs do. See docs/attachments.md.

pub use pc_domain::api::media_read::*;

pc_domain::media_read_api!(table_commands $);
