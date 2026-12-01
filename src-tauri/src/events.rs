// SPDX-License-Identifier: AGPL-3.0-only
//! The events the back end sends to the front end. Each is listed in bindings.rs, which generates its TypeScript.

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri_specta::Event;

/// The app's window got or lost the focus.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct AppFocusChanged {
    pub focused: bool,
}
