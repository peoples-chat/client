// SPDX-License-Identifier: AGPL-3.0-only
//! The app's life on iOS: the runtime is closed when the app goes to the background, unless a call rings in CallKit or
//! goes on (then until it ends) or a radio carries the messages (then for as long as iOS gives time), and opened again
//! when it is active, and its files live in the App Group container. Elsewhere `launch` does nothing and the files are
//! in the app's data directory. See docs/runtime.md.

#[cfg(any(target_os = "ios", test))]
mod app_group;
#[cfg(any(target_os = "ios", test))]
mod background_task;
#[cfg(target_os = "ios")]
mod ios;
#[cfg(any(target_os = "ios", test))]
mod scene;

#[cfg(target_os = "ios")]
use std::path::PathBuf;

use tauri::AppHandle;

/// The directory the storage root is in on iOS. `None` without an App Group container: then nothing can be opened.
#[cfg(target_os = "ios")]
pub(crate) fn app_data(_app: &AppHandle) -> Option<PathBuf> {
    app_group::app_data(ios::app_group_identifier(), ios::group_container)
}

/// Whether the app has no screen yet. With scenes iOS says so in every launch, until the first one is shown. Call it on
/// the main thread.
#[cfg(not(target_os = "ios"))]
pub(crate) fn launched_in_background() -> bool {
    false
}

#[cfg(target_os = "ios")]
pub(crate) fn launched_in_background() -> bool {
    ios::in_background()
}

/// Follows the app to the background and back. Call it on the main thread, after `runtime::launch::launch`.
#[cfg(not(target_os = "ios"))]
pub(crate) fn launch(_app: &AppHandle) {}

#[cfg(target_os = "ios")]
pub(crate) fn launch(app: &AppHandle) {
    ios::launch(app);
}

#[cfg(test)]
#[path = "lifecycle_tests.rs"]
mod tests;
