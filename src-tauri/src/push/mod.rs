// SPDX-License-Identifier: AGPL-3.0-only
//! Push: the device's token, and registering it for the accounts. Not in the app without the feature `push`: see
//! docs/push.md and plugins/push/README.md. Tests compile both.

mod calls;
#[cfg(any(test, feature = "push"))]
mod config;
#[cfg(any(test, feature = "push"))]
mod flow;
#[cfg(any(test, feature = "push"))]
mod native;
#[cfg(any(test, not(feature = "push")))]
mod off;
#[cfg(any(test, feature = "push"))]
mod restore;
mod types;
/// Android's only: on iOS the notification extension gets the push.
#[cfg(any(test, all(feature = "push", target_os = "android")))]
pub(crate) mod wake;

#[cfg(any(test, feature = "push"))]
pub use config::PushServerConfig;
#[cfg(feature = "push")]
pub(crate) use native::launch;
pub use types::*;

#[cfg(any(test, not(feature = "push")))]
use crate::runtime::AppRuntime;

/// What the commands use.
#[cfg(feature = "push")]
pub type AppPush = native::NativePush;
#[cfg(not(feature = "push"))]
pub type AppPush = off::NoPush;

const PLATFORM: PushPlatform = if cfg!(target_os = "android") {
    PushPlatform::Fcm
} else {
    PushPlatform::Apns
};

/// The relay of the push server this build registers with; none in a build without push or without a server.
pub fn server_relay_of_build() -> Option<String> {
    #[cfg(feature = "push")]
    return config::PushServerConfig::of_build().map(|server| server.relay_hint);
    #[cfg(not(feature = "push"))]
    return None;
}

/// Puts what a build without push has in the app's hands. The runtime and the accounts have to be there. Nothing runs
/// until an account is new here: then the user is asked to allow notifications, on phones.
#[cfg(not(feature = "push"))]
pub(crate) fn leave_out(app: &tauri::AppHandle) {
    use tauri::Manager;
    use tauri_plugin_notify::NotifyExt;
    let runtime = app.state::<AppRuntime>().inner().clone();
    let push: AppPush = off::NoPush::new(runtime, Some(app.notify()));
    app.manage(push);
    let handle = app.clone();
    app.state::<crate::accounts::Accounts>()
        .on_added(std::sync::Arc::new(move |account| {
            let handle = handle.clone();
            tauri::async_runtime::spawn(async move {
                handle.state::<AppPush>().enable_by_default(&account).await;
            });
        }));
}

/// For command tests: no device, the real runtime.
#[cfg(test)]
pub(crate) fn without_device(runtime: AppRuntime) -> AppPush {
    #[cfg(feature = "push")]
    return native::without_device(runtime);
    #[cfg(not(feature = "push"))]
    return off::NoPush::new(runtime, None);
}
