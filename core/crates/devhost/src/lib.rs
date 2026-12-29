// SPDX-License-Identifier: AGPL-3.0-only
//! The core's commands by name, with JSON for the arguments and the answer: what the web view's `invoke` is in the app,
//! for a front end that runs in a plain browser (docs/core-split/README.md, phase 3). Made from the core's tables, as
//! the app's Tauri commands are, so both call the same functions with the same arguments.

mod calls;

pub use calls::{Answer, Outbox, Waiting, call};
