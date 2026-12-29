// SPDX-License-Identifier: AGPL-3.0-only
//! Sticker packs, and stickers. Every command names the scope it is for, as those in messages.rs do. See docs/stickers.md.

pub use pc_domain::api::stickers::*;

pc_domain::stickers_api!(table_commands $);
