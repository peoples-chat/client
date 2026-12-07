// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (authorisation and device tokens) and
// whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/notifications/MarmotFirebaseMessagingService.kt,
// NativePushCapability.kt and state/NativePushDelivery.kt (shape)
//! Push tokens of APNs (iOS) and FCM (Android), and the permission to notify. See README.md.
//!
//! The page has no command here: the back end calls `Push`, and decides everything.

use std::fmt;

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Manager, Runtime,
    plugin::{Builder, TauriPlugin},
};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_push);

/// Whether the user lets the app notify.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Permission {
    /// Never asked.
    NotDetermined,
    Denied,
    Granted,
}

/// Why this device has no push service. The first that is missing.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Unavailable {
    /// A desktop system.
    Unsupported,
    /// Android without Google Play services.
    GooglePlayServices,
    /// An Android build without `google-services.json`.
    Firebase,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceStatus {
    pub permission: Permission,
    pub unavailable: Option<Unavailable>,
}

/// What the system says without having been asked. Payloads of pushes never get here: a push only wakes the app.
#[derive(Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum DeviceEvent {
    /// The device's token: hex for APNs, FCM's text for FCM.
    Token { token: String },
    /// The system gave no token.
    TokenFailed,
    /// A push arrived, or FCM dropped some. Android only: on iOS the notification extension gets them.
    Wake,
}

/// A token names this device to the push service, so it is not for logs.
impl fmt::Debug for DeviceEvent {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::Token { .. } => "Token",
            Self::TokenFailed => "TokenFailed",
            Self::Wake => "Wake",
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum Error {
    #[error("this system has no push service")]
    Unsupported,
    /// The native side did not answer as agreed. Its text can quote the token, so it is dropped.
    #[error("the native push plugin failed")]
    Native,
}

/// The native side.
pub struct Push<R: Runtime> {
    #[cfg(mobile)]
    handle: tauri::plugin::PluginHandle<R>,
    #[cfg(not(mobile))]
    handle: std::marker::PhantomData<fn() -> R>,
}

impl<R: Runtime> Clone for Push<R> {
    fn clone(&self) -> Self {
        Self {
            handle: self.handle.clone(),
        }
    }
}

#[cfg(mobile)]
impl<R: Runtime> Push<R> {
    /// Sends events to `on_event` from now on, and those the native side kept until now.
    pub async fn listen(
        &self,
        on_event: impl Fn(DeviceEvent) + Send + Sync + 'static,
    ) -> Result<(), Error> {
        #[derive(Serialize)]
        struct Args {
            events: tauri::ipc::Channel<serde::de::IgnoredAny>,
        }
        // The plugin API's channels carry what the native side sends as JSON text.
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

    /// Asks the user, if the system still lets the app ask. True when notifications are allowed.
    pub async fn request_permission(&self) -> Result<bool, Error> {
        #[derive(Deserialize)]
        struct Answer {
            granted: bool,
        }
        let answer: Answer = self.call("requestPermission", ()).await?;
        Ok(answer.granted)
    }

    /// Asks the system for the token. It comes as an event.
    pub async fn register(&self) -> Result<(), Error> {
        self.call("register", ()).await
    }

    /// Whether the system may renew the token by itself. FCM does nothing of the kind until this is on.
    pub async fn set_auto_init(&self, enabled: bool) -> Result<(), Error> {
        #[derive(Serialize)]
        struct Args {
            enabled: bool,
        }
        self.call("setAutoInit", Args { enabled }).await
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

#[cfg(not(mobile))]
impl<R: Runtime> Push<R> {
    pub async fn listen(
        &self,
        _on_event: impl Fn(DeviceEvent) + Send + Sync + 'static,
    ) -> Result<(), Error> {
        Err(Error::Unsupported)
    }

    /// A desktop system has no push service, and this plugin does not ask about its notifications.
    pub async fn status(&self) -> Result<DeviceStatus, Error> {
        Ok(DeviceStatus {
            permission: Permission::NotDetermined,
            unavailable: Some(Unavailable::Unsupported),
        })
    }

    pub async fn request_permission(&self) -> Result<bool, Error> {
        Err(Error::Unsupported)
    }

    pub async fn register(&self) -> Result<(), Error> {
        Err(Error::Unsupported)
    }

    pub async fn set_auto_init(&self, _enabled: bool) -> Result<(), Error> {
        Err(Error::Unsupported)
    }
}

pub trait PushExt<R: Runtime> {
    fn push(&self) -> Push<R>;
}

impl<R: Runtime> PushExt<R> for AppHandle<R> {
    fn push(&self) -> Push<R> {
        self.state::<Push<R>>().inner().clone()
    }
}

/// On iOS the Swift plugin is made in this setup, which Tauri runs in `Builder::build`, before UIKit makes the app's delegate:
/// it adds the token callbacks to the delegate's class then (`RemoteNotificationCallbacks.swift`).
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("push")
        .setup(|app, _api| {
            #[cfg(target_os = "android")]
            let handle = _api.register_android_plugin("chat.peoples.push", "PushPlugin")?;
            #[cfg(target_os = "ios")]
            let handle = _api.register_ios_plugin(init_plugin_push)?;
            #[cfg(not(mobile))]
            let handle = std::marker::PhantomData;
            app.manage(Push::<R> { handle });
            Ok(())
        })
        .build()
}
