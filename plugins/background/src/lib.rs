// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/NotificationDeliveryController.kt
// (setBackgroundConnectionEnabled, startBackgroundConnectionService, onBackgroundConnectionStartRejected,
// onBackgroundConnectionRuntimeExhausted: what reaches the app) and notifications/BackgroundConnectionPreferences.kt
//! The background connection on Android: a foreground service that keeps the runtime and its relays connected while the
//! app is not on the screen, and starts again after a restart of the phone. See README.md.
//!
//! The page has no command here: the back end calls `Background`, and decides everything. On every other system it
//! answers `Unsupported`.

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Manager, Runtime,
    plugin::{Builder, TauriPlugin},
};

/// The device's side of the background connection.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceStatus {
    /// The user's choice, kept by the device. On until turned off, as in White Noise.
    pub enabled: bool,
    /// Whether the app may show notifications. Without it a background connection has nothing to show.
    pub notifications_allowed: bool,
}

/// What the service says when nobody asked.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum DeviceEvent {
    /// Android refused the foreground service that the user turned on. The choice is off again.
    StartRejected,
    /// The runtime would not start in the service, four times. The choice is off again.
    Exhausted,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum Error {
    #[error("this system has no background connection")]
    Unsupported,
    #[error("the native background plugin failed")]
    Native,
}

pub struct Background<R: Runtime> {
    #[cfg(target_os = "android")]
    handle: tauri::plugin::PluginHandle<R>,
    #[cfg(not(target_os = "android"))]
    handle: std::marker::PhantomData<fn() -> R>,
}

impl<R: Runtime> Clone for Background<R> {
    fn clone(&self) -> Self {
        Self {
            handle: self.handle.clone(),
        }
    }
}

#[cfg(target_os = "android")]
impl<R: Runtime> Background<R> {
    /// Sends events to `on_event` from now on.
    pub async fn listen(
        &self,
        on_event: impl Fn(DeviceEvent) + Send + Sync + 'static,
    ) -> Result<(), Error> {
        #[derive(Serialize)]
        struct Args {
            events: tauri::ipc::Channel<serde::de::IgnoredAny>,
        }
        let events = tauri::ipc::Channel::new(move |body| {
            if let Ok(event) = body.deserialize::<DeviceEvent>() {
                on_event(event);
            }
            Ok(())
        });
        self.call("listen", Args { events }).await
    }

    pub async fn status(&self) -> Result<DeviceStatus, Error> {
        self.call("status", ()).await
    }

    /// Keeps the choice and starts or stops the service. True when Android took the start; it can still refuse it
    /// later, which comes as `StartRejected`.
    pub async fn set_enabled(&self, enabled: bool) -> Result<bool, Error> {
        #[derive(Serialize)]
        struct Args {
            enabled: bool,
        }
        #[derive(Deserialize)]
        struct Answer {
            started: bool,
        }
        let answer: Answer = self.call("setEnabled", Args { enabled }).await?;
        Ok(answer.started)
    }

    async fn call<T: serde::de::DeserializeOwned>(
        &self,
        command: &str,
        args: impl Serialize,
    ) -> Result<T, Error> {
        self.handle
            .run_mobile_plugin_async(command, args)
            .await
            .map_err(|_| Error::Native)
    }
}

#[cfg(not(target_os = "android"))]
impl<R: Runtime> Background<R> {
    pub async fn listen(
        &self,
        _on_event: impl Fn(DeviceEvent) + Send + Sync + 'static,
    ) -> Result<(), Error> {
        Err(Error::Unsupported)
    }

    pub async fn status(&self) -> Result<DeviceStatus, Error> {
        Err(Error::Unsupported)
    }

    pub async fn set_enabled(&self, _enabled: bool) -> Result<bool, Error> {
        Err(Error::Unsupported)
    }
}

pub trait BackgroundExt<R: Runtime> {
    fn background(&self) -> Background<R>;
}

impl<R: Runtime> BackgroundExt<R> for AppHandle<R> {
    fn background(&self) -> Background<R> {
        self.state::<Background<R>>().inner().clone()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("background")
        .setup(|app, _api| {
            #[cfg(target_os = "android")]
            let handle =
                _api.register_android_plugin("chat.peoples.background", "BackgroundPlugin")?;
            #[cfg(not(target_os = "android"))]
            let handle = std::marker::PhantomData;
            app.manage(Background::<R> { handle });
            Ok(())
        })
        .build()
}
