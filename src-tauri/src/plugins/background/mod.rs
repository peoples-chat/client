// SPDX-License-Identifier: AGPL-3.0-only
//! The background connection on Android: a foreground service that keeps the runtime connected while the app is away,
//! its return after a restart, the runtime in a process without an activity, and the network's callbacks. See
//! plugins/background/README.md. On every other system the connection is unavailable and nothing here runs.

// Only Android calls most of this; the tests run it on every system.
#![cfg_attr(not(target_os = "android"), allow(dead_code))]

#[cfg(target_os = "android")]
pub(crate) mod android;
pub(crate) mod process;

/// The rules are the core's: when the connection is turned on, how the service starts the runtime, and what Android's
/// callbacks say about the network.
pub(crate) use pc_domain::notify::background::network;
#[cfg(target_os = "android")]
pub(crate) use pc_domain::notify::background::supervisor;
use pc_domain::notify::background::{
    BackgroundConnection, BackgroundConnectionStop, BackgroundError, BackgroundErrorCode,
};
use tauri::{AppHandle, Manager};
use tauri_plugin_background::{BackgroundExt, DeviceEvent};

/// The service, over the plugin: the core's `Background` on Android. Every other system's core is given none.
pub(crate) struct PluginDevice(pub(crate) AppHandle);

#[async_trait::async_trait]
impl pc_domain::ports::Background for PluginDevice {
    async fn status(&self) -> Result<BackgroundConnection, BackgroundError> {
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
        process::set_wanted(enabled);
        self.0
            .background()
            .set_enabled(enabled)
            .await
            .map_err(|_| BackgroundErrorCode::BackgroundUnavailable.into())
    }
}

/// Follows the service and the network. Call it in the setup, after `launch::core`.
#[cfg(target_os = "android")]
pub(crate) fn launch(app: &AppHandle) {
    let runtime = app.state::<crate::runtime::AppRuntime>().inner().clone();
    process::follow_network(runtime);
    follow_networks_for_attachments(app);
    follow_service(app);
}

#[cfg(not(target_os = "android"))]
pub(crate) fn launch(_app: &AppHandle) {}

/// Tells the core when the connection turned off by itself: Android refused the service, or the runtime would not
/// start in it. The core has to be there.
fn follow_service(app: &AppHandle) {
    let core = app.state::<pc_domain::Core>().inner().clone();
    let background = app.background();
    tauri::async_runtime::spawn(async move {
        let listening = background.listen(move |event| {
            core.background_stopped(match event {
                DeviceEvent::StartRejected => BackgroundConnectionStop::StartRejected,
                DeviceEvent::Exhausted => BackgroundConnectionStop::Exhausted,
            });
        });
        let _ = listening.await;
    });
}

/// What Android says about the network decides what is downloaded automatically, instead of the web view's online flag.
#[cfg(target_os = "android")]
fn follow_networks_for_attachments(app: &AppHandle) {
    let handle = app.clone();
    let mut states = process::networks();
    tauri::async_runtime::spawn(async move {
        loop {
            if process::networks_known() {
                let networks = states.borrow_and_update().networks.clone();
                if let Some(core) = handle.try_state::<pc_domain::Core>() {
                    let attachments = core.attachments();
                    if attachments.auto_download.set_networks(networks) {
                        attachments.changed();
                    }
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
