// SPDX-License-Identifier: AGPL-3.0-only
//! Rules that need no account and do no I/O: which characters of text from other people are kept (`chars`), that text
//! made safe to show (`text`, `preview_text`), whether it is one emoji (`emoji`), which hosts and addresses in it may be
//! used (`hosts`, `address`), which are a relay's (`relays`), what a message is besides text (`content`), which links
//! are the app's own (`links`), the names of files that are saved (`files`), and, with the feature `markdown`, a
//! message's Markdown (`markdown`). No MDK but its Markdown parser, no Tauri. See docs/core-split/README.md, 4.2.

pub mod address;
pub mod chars;
pub mod content;
pub mod emoji;
pub mod files;
pub mod hosts;
#[cfg(feature = "markdown")]
pub mod link_policy;
pub mod links;
#[cfg(feature = "markdown")]
pub mod markdown;
#[cfg(feature = "markdown")]
pub mod message_body;
pub mod preview_text;
pub mod punycode;
pub mod relays;
pub mod shown_text;
pub mod text;
