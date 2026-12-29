// SPDX-License-Identifier: AGPL-3.0-only
//! The one `marmot-app` runtime in the app. How it is configured, opened, started, suspended and closed is the crate
//! pc-marmot's (`runtime` there, named again here); what needs Tauri is here: the launch and the event. See
//! docs/runtime.md.

#[cfg(test)]
mod keychain_tests;
pub(crate) mod launch;
mod state;

pub use pc_marmot::runtime::*;
pub use state::RuntimeStateChanged;
