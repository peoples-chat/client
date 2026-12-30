// SPDX-License-Identifier: AGPL-3.0-only
//! Attachments are the crate pc-domain's `media`. Here is what names the system: the protection of a copy that is lent
//! (`read::protection`) and the Apple encoder (`write::shrink_apple`). See docs/attachments.md.

pub mod read;
pub mod write;
