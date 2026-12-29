// SPDX-License-Identifier: AGPL-3.0-only
//! Attachments are the crate pc-domain's `media`; this module names it again. Here is what still names Tauri: the
//! scheme `attachment` (`read::serve`) and the Apple encoder (`write::shrink_apple`). See docs/attachments.md.

pub mod read;
pub mod write;

pub use pc_domain::media::*;
