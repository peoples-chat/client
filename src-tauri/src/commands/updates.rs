// SPDX-License-Identifier: AGPL-3.0-only
//! The updater of the direct downloads (docs/updates.md). Where there is none, the status says `off` and why, and the
//! commands that would act answer `off`.

use tauri::{AppHandle, Manager, State};

use crate::updates::{UpdateError, UpdateStatus, UpdatesState};

/// Where the updater is, the version that runs and the choice of automatic checks.
#[tauri::command]
#[specta::specta]
pub fn update_status(updates: State<'_, UpdatesState>) -> UpdateStatus {
    updates.0.status()
}

/// "Check now": asks at once, whatever the time of the last check. A check under way is waited for.
#[tauri::command]
#[specta::specta]
pub async fn check_for_update(app: AppHandle) -> UpdateStatus {
    let updates = app.state::<UpdatesState>().0.clone();
    updates.check(false).await
}

/// Downloads the update the last check found, after the user agreed. `updateStatusChanged` tells its progress.
#[tauri::command]
#[specta::specta]
pub fn download_update(updates: State<'_, UpdatesState>) -> Result<UpdateStatus, UpdateError> {
    let updates = updates.0.clone();
    let status = updates.begin_download()?;
    tauri::async_runtime::spawn(async move { updates.finish_download().await });
    Ok(status)
}

/// "Restart now": installs the downloaded update and starts the app again. When installing fails, the status says so.
#[tauri::command]
#[specta::specta]
pub async fn restart_to_update(app: AppHandle) -> Result<UpdateStatus, UpdateError> {
    let updates = app.state::<UpdatesState>().0.clone();
    // Off the main thread: on a Mac the plugin may ask for the password there, and waits for it.
    tauri::async_runtime::spawn_blocking(move || updates.restart())
        .await
        .unwrap_or(Err(crate::updates::UpdateErrorCode::NotReady.into()))
}

/// Turns the automatic checks on or off. They are on until the user turns them off.
#[tauri::command]
#[specta::specta]
pub fn set_automatic_update_checks(
    enabled: bool,
    updates: State<'_, UpdatesState>,
) -> Result<UpdateStatus, UpdateError> {
    updates.0.set_automatic_checks(enabled)
}

area_commands!($ updates [update_status, check_for_update, download_update, restart_to_update, set_automatic_update_checks]);
