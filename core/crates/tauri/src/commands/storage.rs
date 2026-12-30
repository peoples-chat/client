// SPDX-License-Identifier: AGPL-3.0-only
//! The space attachments take on this device. Every command names the scope it is for, as those in messages.rs do. See
//! docs/storage.md.

pub use pc_domain::api::storage::*;

pc_domain::storage_api!(table_commands $);
