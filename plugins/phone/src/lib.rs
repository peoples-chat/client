// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/AppLock.swift (AppLockCapability), Core/WindowCaptureProtection.swift
// , Profile/QRScannerFailure.swift (camera authorisation) and Onboarding/SensitiveClipboard.swift (a secret on the clipboard),
// as the back end sees them
//! What only the phone's system can do for the app: authenticate the owner, cover the app, say whether the camera may be
//! used, and keep a copied secret on the clipboard for a while only. See README.md.
//!
//! The page has no command here: the back end calls `Phone`.

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{
    AppHandle, Manager, Runtime,
    plugin::{Builder, TauriPlugin},
};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_phone);

/// What the phone recognises its owner by.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Biometry {
    /// A passcode only, or Android, which does not say.
    None,
    FaceId,
    TouchId,
    OpticId,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LockCapability {
    /// Whether the owner can be authenticated: by biometrics or the phone's own passcode.
    pub available: bool,
    pub biometry: Biometry,
}

/// Whether the app may use the camera.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum CameraAccess {
    Granted,
    NotDetermined,
    Denied,
    /// By the phone's administrator or parental controls: the user cannot change it.
    Restricted,
}

/// What is to be kept from sight.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ScreenPrivacy {
    /// In the app switcher and in recordings.
    pub hide_content: bool,
    /// The app lock is on: the app is covered while it is not in use, and until `release_cover`.
    pub lock: bool,
    /// The lock screen is shown.
    pub locked: bool,
}

/// The app's theme, as the system's own parts are to show it: the status bar, the keyboard, the cover.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ThemeChoice {
    /// The system's.
    #[default]
    System,
    Light,
    Dark,
}

/// The theme, and whether it comes out dark: Android's bars are set by the outcome, not by the choice.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Appearance {
    pub theme: ThemeChoice,
    pub dark: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ScenePhase {
    Active,
    /// On the screen but not in use: a system alert, the app switcher.
    Inactive,
    Background,
}

/// The app came or went.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SceneChange {
    pub phase: ScenePhase,
    /// When it happened, in Unix milliseconds. It can be heard of much later, when the app runs again.
    #[specta(type = u32)]
    pub at_ms: f64,
    /// Names the cover of this change, for `release_cover`.
    pub cover: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum Error {
    #[error("only phones can do this")]
    Unsupported,
    /// The native side did not answer as agreed. Its text is dropped.
    #[error("the native phone plugin failed")]
    Native,
}

/// The native side.
pub struct Phone<R: Runtime> {
    #[cfg(mobile)]
    handle: tauri::plugin::PluginHandle<R>,
    #[cfg(not(mobile))]
    handle: std::marker::PhantomData<fn() -> R>,
}

impl<R: Runtime> Clone for Phone<R> {
    fn clone(&self) -> Self {
        Self {
            handle: self.handle.clone(),
        }
    }
}

#[cfg(mobile)]
impl<R: Runtime> Phone<R> {
    /// Sends every change to `on_change` from now on.
    pub async fn listen(
        &self,
        on_change: impl Fn(SceneChange) + Send + Sync + 'static,
    ) -> Result<(), Error> {
        #[derive(Serialize)]
        struct Args {
            events: tauri::ipc::Channel<serde::de::IgnoredAny>,
        }
        // The plugin API's channels carry what the native side sends as JSON text.
        let events = tauri::ipc::Channel::new(move |body| {
            if let Ok(change) = body.deserialize::<SceneChange>() {
                on_change(change);
            }
            Ok(())
        });
        self.call("listen", Args { events }).await
    }

    pub async fn capability(&self) -> Result<LockCapability, Error> {
        self.call("capability", ()).await
    }

    /// Asks the owner to prove who they are. `reason` is shown. False when they did not.
    pub async fn authenticate(&self, reason: String) -> Result<bool, Error> {
        #[derive(Serialize)]
        struct Args {
            reason: String,
        }
        #[derive(Deserialize)]
        struct Answer {
            authenticated: bool,
        }
        let answer: Answer = self.call("authenticate", Args { reason }).await?;
        Ok(answer.authenticated)
    }

    pub async fn set_privacy(&self, privacy: ScreenPrivacy) -> Result<(), Error> {
        self.call("setPrivacy", privacy).await
    }

    /// The page shows what it may show: takes away the cover of that change, unless a newer one has begun.
    pub async fn release_cover(&self, cover: u32) -> Result<(), Error> {
        #[derive(Serialize)]
        struct Args {
            cover: u32,
        }
        self.call("releaseCover", Args { cover }).await
    }

    /// The system's parts of the app take the app's theme.
    pub async fn set_appearance(&self, appearance: Appearance) -> Result<(), Error> {
        self.call("setAppearance", appearance).await
    }

    pub async fn camera_access(&self) -> Result<CameraAccess, Error> {
        #[derive(Deserialize)]
        struct Answer {
            access: CameraAccess,
        }
        let answer: Answer = self.call("cameraAccess", ()).await?;
        Ok(answer.access)
    }

    /// A call is placed or taken: Android asks for the microphone with its own dialog, once, and answers whether it may be
    /// used. iOS asks by itself when the call opens it: `Unsupported`, as on a computer.
    pub async fn ask_microphone(&self) -> Result<bool, Error> {
        if cfg!(target_os = "ios") {
            return Err(Error::Unsupported);
        }
        #[derive(Deserialize)]
        struct Answer {
            granted: bool,
        }
        let answer: Answer = self.call("askMicrophone", ()).await?;
        Ok(answer.granted)
    }

    /// Opens the system's settings of the app. False when the system refuses.
    pub async fn open_settings(&self) -> Result<bool, Error> {
        #[derive(Deserialize)]
        struct Answer {
            opened: bool,
        }
        let answer: Answer = self.call("openSettings", ()).await?;
        Ok(answer.opened)
    }

    /// Puts a secret on the clipboard for `seconds`, on this phone only: iOS lets it expire and keeps it from other devices;
    /// Android marks it sensitive and clears it then, unless something else was copied meanwhile.
    pub async fn copy_secret(&self, text: String, seconds: u64) -> Result<(), Error> {
        #[derive(Serialize)]
        struct Args {
            text: String,
            seconds: u64,
        }
        self.call("copySecret", Args { text, seconds }).await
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

/// A desktop system: nothing to lock with, nothing to cover.
#[cfg(not(mobile))]
impl<R: Runtime> Phone<R> {
    pub async fn listen(
        &self,
        _on_change: impl Fn(SceneChange) + Send + Sync + 'static,
    ) -> Result<(), Error> {
        Err(Error::Unsupported)
    }

    pub async fn capability(&self) -> Result<LockCapability, Error> {
        Err(Error::Unsupported)
    }

    pub async fn authenticate(&self, _reason: String) -> Result<bool, Error> {
        Err(Error::Unsupported)
    }

    pub async fn set_privacy(&self, _privacy: ScreenPrivacy) -> Result<(), Error> {
        Err(Error::Unsupported)
    }

    pub async fn release_cover(&self, _cover: u32) -> Result<(), Error> {
        Err(Error::Unsupported)
    }

    pub async fn set_appearance(&self, _appearance: Appearance) -> Result<(), Error> {
        Err(Error::Unsupported)
    }

    pub async fn camera_access(&self) -> Result<CameraAccess, Error> {
        Err(Error::Unsupported)
    }

    pub async fn open_settings(&self) -> Result<bool, Error> {
        Err(Error::Unsupported)
    }

    /// A computer asks by itself when the call opens the microphone.
    pub async fn ask_microphone(&self) -> Result<bool, Error> {
        Err(Error::Unsupported)
    }

    /// A computer's clipboard is the back end's own.
    pub async fn copy_secret(&self, _text: String, _seconds: u64) -> Result<(), Error> {
        Err(Error::Unsupported)
    }
}

pub trait PhoneExt<R: Runtime> {
    fn phone(&self) -> Phone<R>;
}

impl<R: Runtime> PhoneExt<R> for AppHandle<R> {
    fn phone(&self) -> Phone<R> {
        self.state::<Phone<R>>().inner().clone()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("phone")
        .setup(|app, _api| {
            #[cfg(target_os = "android")]
            let handle = _api.register_android_plugin("chat.peoples.phone", "PhonePlugin")?;
            #[cfg(target_os = "ios")]
            let handle = _api.register_ios_plugin(init_plugin_phone)?;
            #[cfg(not(mobile))]
            let handle = std::marker::PhantomData;
            app.manage(Phone::<R> { handle });
            Ok(())
        })
        .build()
}
