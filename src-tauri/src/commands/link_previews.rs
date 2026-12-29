// SPDX-License-Identifier: AGPL-3.0-only
//! Link previews and Nostr event cards. See docs/link-previews.md.

pub use pc_domain::api::link_previews::*;

pc_domain::link_previews_api!(table_commands $);
