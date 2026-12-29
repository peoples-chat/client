// SPDX-License-Identifier: AGPL-3.0-only
//! The calls of the active account are the crate pc-domain's `calls`; this module names it again. Here is what still
//! names Tauri: the system's call screen (`system`, which speaks in the call plugin's types) and Android's shim for the
//! engine.

#[doc(hidden)]
#[cfg(all(target_os = "android", feature = "calls-media"))]
mod android;
pub mod system;

pub use pc_domain::calls::*;
