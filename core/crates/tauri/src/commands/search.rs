// SPDX-License-Identifier: AGPL-3.0-only
//! Searching messages in Rust: of all chats, and of one. The pages never leave this process. See docs/search.md.

pub use pc_domain::api::search::*;

pc_domain::search_api!(table_commands $);
