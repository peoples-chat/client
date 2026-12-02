// SPDX-License-Identifier: AGPL-3.0-only
//! What the app does with the runtime at launch and exit.

use std::time::Duration;

use tauri::{AppHandle, Manager};
use tauri_specta::Event;

use super::{AppRuntime, MarmotHost, RuntimeOwner, RuntimeStateChanged, development};
use crate::plugins::lifecycle;

/// The host over the user's own data, or a debug build's data for a local relay. It opens nothing yet.
pub(crate) fn host(app: &AppHandle) -> MarmotHost {
    #[cfg(not(target_os = "ios"))]
    let app_data = app.path().app_data_dir().ok();
    #[cfg(target_os = "ios")]
    let app_data = lifecycle::app_data(app);
    host_at(app_data)
}

/// The same, from the app's data directory. Android's background connection opens it before Tauri has started.
pub(crate) fn host_at(app_data: Option<std::path::PathBuf>) -> MarmotHost {
    let (app_data, config) = development::opened(app_data);
    MarmotHost::new(app_data, config)
}

/// The host over a test's own folder: a debug build moves nothing beside it.
#[cfg(any(feature = "e2e", test))]
#[cfg_attr(not(feature = "e2e"), allow(dead_code))]
pub(crate) fn host_in(folder: std::path::PathBuf) -> MarmotHost {
    let (app_data, config) = development::opened_in(folder);
    MarmotHost::new(app_data, config)
}

/// The folder and configuration a notification wake opens, as the app would: see `crate::wake`.
pub(crate) fn wake_config(
    app_data: std::path::PathBuf,
) -> (std::path::PathBuf, super::RuntimeConfig) {
    let (chosen, config) = development::opened(Some(app_data.clone()));
    (chosen.unwrap_or(app_data), config)
}

/// Puts the runtime in the app's hands, sends its state to the front end, and starts it. Call it on the main thread.
pub(crate) fn launch(app: &AppHandle, host: MarmotHost) {
    // On Android the background connection may have made it already, in this process, before there was an activity.
    let owner: AppRuntime = crate::plugins::background::process::owner(|| RuntimeOwner::new(host));
    app.manage(owner.clone());
    let mut states = owner.subscribe();
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        while states.changed().await.is_ok() {
            let state = *states.borrow_and_update();
            // The only failure is a window that is closing, which needs no event.
            let _ = RuntimeStateChanged { state }.emit(&handle);
        }
    });
    // In the background nothing is opened: the lifecycle plugin does when the app is active.
    if !lifecycle::launched_in_background() {
        // A failure is in the state.
        tauri::async_runtime::spawn(owner.start());
    }
}

/// How long the process waits for the runtime when it ends. MDK gives its own workers five seconds; after this the
/// system releases what is left.
const EXIT_TIMEOUT: Duration = Duration::from_secs(10);

/// Closes the runtime before the process ends.
pub(crate) fn exit(app: &AppHandle) {
    if let Some(owner) = app.try_state::<AppRuntime>() {
        tauri::async_runtime::block_on(async {
            let _ = tokio::time::timeout(EXIT_TIMEOUT, owner.shut_down()).await;
        });
    }
}
