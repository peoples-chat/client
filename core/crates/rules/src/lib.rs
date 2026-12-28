// SPDX-License-Identifier: AGPL-3.0-only
//! Rules that need no account and do no I/O: text from other people made safe to show (`text`, `preview_text`), which
//! addresses in it may be used (`address`), what a message is besides text (`content`), and, with the feature
//! `markdown`, a message's Markdown (`markdown`). No MDK but its Markdown parser, no Tauri. See
//! docs/core-split/README.md, 4.2.

pub mod address;
pub mod content;
#[cfg(feature = "markdown")]
pub mod markdown;
pub mod preview_text;
pub mod text;
