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

/// Puts what a build without push has in the app's hands. The runtime has to be there. Nothing runs.
#[cfg(not(feature = "push"))]
pub(crate) fn leave_out(app: &tauri::AppHandle) {
    use tauri::Manager;
    let push: AppPush = off::NoPush::new(app.state::<AppRuntime>().inner().clone());
    app.manage(push);
}

/// For command tests: no device, the real runtime.
#[cfg(test)]
pub(crate) fn without_device(runtime: AppRuntime) -> AppPush {
    #[cfg(feature = "push")]
    return native::without_device(runtime);
    #[cfg(not(feature = "push"))]
    return off::NoPush::new(runtime);
}
