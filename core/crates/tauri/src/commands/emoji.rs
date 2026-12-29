// SPDX-License-Identifier: AGPL-3.0-only
//! Emoji sets and installed custom emoji. Every command names the scope it is for, as those in messages.rs do. See
//! docs/stickers.md.

pub use pc_domain::api::emoji::*;

pc_domain::emoji_api!(table_commands $);
