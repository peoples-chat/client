// SPDX-License-Identifier: AGPL-3.0-only
//! The background connection on Android: a foreground service that keeps the runtime connected while the app is away,
//! its return after a restart, the runtime in a process without an activity, and the network's callbacks. See
//! plugins/background/README.md. On every other system the connection is unavailable and nothing here runs.

// Only Android calls most of this; the tests run it on every system.
#![cfg_attr(not(target_os = "android"), allow(dead_code))]

#[cfg(target_os = "android")]
pub(crate) mod android;
pub(crate) mod delivery;
pub(crate) mod network;
pub(crate) mod process;
pub(crate) mod supervisor;

use tauri::AppHandle;
#[cfg(target_os = "android")]
use tauri::Manager;

pub use delivery::{
    BackgroundConnection, BackgroundConnectionChanged, BackgroundError, BackgroundErrorCode,
};

/// The device's side, over the plugin.
pub(crate) struct PluginDevice(pub(crate) AppHandle);

#[cfg(target_os = "android")]
impl delivery::Device for PluginDevice {
    async fn status(&self) -> Result<BackgroundConnection, BackgroundError> {
        use tauri_plugin_background::BackgroundExt;
        let status = self
            .0
            .background()
            .status()
            .await
            .map_err(|_| BackgroundErrorCode::BackgroundUnavailable)?;
        Ok(BackgroundConnection {
            available: true,
            enabled: status.enabled,
            notifications_allowed: status.notifications_allowed,
        })
    }

    async fn set_enabled(&self, enabled: bool) -> Result<bool, BackgroundError> {
        use tauri_plugin_background::BackgroundExt;
        process::set_wanted(enabled);
        self.0
            .background()
            .set_enabled(enabled)
            .await
            .map_err(|_| BackgroundErrorCode::BackgroundUnavailable.into())
    }
}

#[cfg(not(target_os = "android"))]
impl delivery::Device for PluginDevice {
    async fn status(&self) -> Result<BackgroundConnection, BackgroundError> {
        Ok(BackgroundConnection::UNAVAILABLE)
    }

    async fn set_enabled(&self, _enabled: bool) -> Result<bool, BackgroundError> {
        Err(BackgroundErrorCode::BackgroundUnavailable.into())
    }
}

/// The account's local notifications, through what the push area offers with and without push.
pub(crate) struct AccountNotifications<'a>(pub(crate) &'a pc_domain::notify::push::AppPush);

impl delivery::LocalNotifications for AccountNotifications<'_> {
    async fn enabled(&self, account_ref: &str) -> Result<bool, ()> {
        let settings = self.0.settings(account_ref).await.map_err(|_| ())?;
        Ok(settings.local_notifications_enabled)
    }

    async fn enable(&self, account_ref: &str) -> Result<(), ()> {
        self.0
            .set_local(account_ref, true)
            .await
            .map(|_| ())
            .map_err(|_| ())
    }
}

/// Follows the service and the network. Call it in the setup, after `runtime::launch::launch`.
#[cfg(target_os = "android")]
pub(crate) fn launch(app: &AppHandle) {
    use delivery::BackgroundConnectionStop;
    use tauri_plugin_background::{BackgroundExt, DeviceEvent};
    use tauri_specta::Event;

    let runtime = app.state::<crate::runtime::AppRuntime>().inner().clone();
    process::follow_network(runtime);
    follow_networks_for_attachments(app);
    let (background, handle) = (app.background(), app.clone());
    tauri::async_runtime::spawn(async move {
        let listening = background.listen(move |event| {
            let stop = match event {
                DeviceEvent::StartRejected => BackgroundConnectionStop::StartRejected,
                DeviceEvent::Exhausted => BackgroundConnectionStop::Exhausted,
            };
            // The only failure is a window that is closing, which needs no event.
            let _ = BackgroundConnectionChanged { stop }.emit(&handle);
        });
        let _ = listening.await;
    });
}

#[cfg(not(target_os = "android"))]
pub(crate) fn launch(_app: &AppHandle) {}

/// What Android says about the network decides what is downloaded automatically, instead of the web view's online flag.
#[cfg(target_os = "android")]
fn follow_networks_for_attachments(app: &AppHandle) {
    let handle = app.clone();
    let mut states = process::networks();
    tauri::async_runtime::spawn(async move {
        loop {
            if process::networks_known() {
                let networks = states.borrow_and_update().networks.clone();
                if let Some(attachments) =
                    handle.try_state::<crate::media::read::policy::AttachmentPolicy>()
                    && attachments.auto_download.set_networks(networks)
                {
                    attachments.changed();
                }
            }
            if states.changed().await.is_err() {
                return;
            }
        }
    });
}

/// What the app knows of the network besides the web view's online flag: on Android what the system says, once its
/// callbacks run.
pub(crate) struct Networks;

impl pc_domain::ports::Network for Networks {
    fn told_by_system(&self) -> bool {
        process::networks_known()
    }
}

/// The account's local notifications were turned off: the background connection goes with them, as in White Noise.
pub(crate) async fn local_notifications_turned_off(app: &AppHandle) {
    use delivery::Device;
    let device = PluginDevice(app.clone());
    if device.status().await.is_ok_and(|status| status.enabled) {
        let _ = device.set_enabled(false).await;
    }
}
