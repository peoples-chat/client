// SPDX-License-Identifier: AGPL-3.0-only
//! The updater of the direct downloads is the crate pc-domain's `updates`; this module names it again. Here is what
//! names Tauri's updater plugin (`plugin`) and the check of the public key (`key`). See docs/updates.md.

pub mod key;
#[cfg(all(feature = "updater", desktop))]
pub(crate) mod plugin;

pub use pc_domain::updates::*;
