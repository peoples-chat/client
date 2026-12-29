// SPDX-License-Identifier: AGPL-3.0-only
//! The calls of the active account are the crate pc-domain's `calls`; this module names it again. Here is Android's
//! shim for the engine, which Kotlin finds by name in the app's library.

#[doc(hidden)]
#[cfg(all(target_os = "android", feature = "calls-media"))]
mod android;

pub use pc_domain::calls::*;
