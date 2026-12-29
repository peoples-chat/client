// SPDX-License-Identifier: AGPL-3.0-only
//! The core's commands by name, with JSON for the arguments and the answer: what the web view's `invoke` is in the app,
//! for a front end that runs in a plain browser (docs/core-split/dev-host.md). Made from the core's tables, as the
//! app's Tauri commands are, so both call the same functions with the same arguments.
//!
//! With the feature `host`: the dev host itself, a server on this machine that gives each page a world of its own.

mod calls;
#[cfg(feature = "host")]
pub mod host;

pub use calls::{Answer, Outbox, Waiting, call};
