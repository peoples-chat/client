// SPDX-License-Identifier: AGPL-3.0-only
//! Opening, suspending and closing the runtime.

use tauri::State;

use crate::runtime::{AppRuntime, RuntimeError, RuntimeState};

/// Where the runtime is in its life. `runtimeStateChanged` follows it.
#[tauri::command]
#[specta::specta]
pub fn runtime_state(runtime: State<'_, AppRuntime>) -> RuntimeState {
    runtime.state()
}

/// Tries again to start the runtime after it failed. Answers with the state once it runs.
#[tauri::command]
#[specta::specta]
pub async fn start_runtime(runtime: State<'_, AppRuntime>) -> Result<RuntimeState, RuntimeError> {
    runtime.start().await
}

area_commands!($ lifecycle [runtime_state, start_runtime]);
