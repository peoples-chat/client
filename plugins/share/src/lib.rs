// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/ActivityShareSheet.swift, whitenoise-android's share/OutboundShare.kt
// (the send intent and its chooser), whitenoise-ios/whitenoise-ios/Components/WNPhotoSourcePicker.swift (the photo
// library) and whitenoise-android's ui/conversation/media/MediaStoreSave.kt (saving to the gallery), as the back end sees them
//! The system's share sheet, its picker of photos and videos, and its photo library to save to. See README.md. The newest
//! photos and videos for the attach sheet's strip (`recent_media`) are the design's (m-attach); White Noise has no such strip.
//!
//! The page has no command here: the back end calls `Share`, and decides what may be shared.

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Manager, Runtime,
    plugin::{Builder, TauriPlugin},
};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_share);

/// A file for the share sheet. It must stay where it is until `share` answers.
#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboundFile {
    pub path: String,
    pub media_type: String,
    /// What the receiving app is told the file is called.
    pub file_name: String,
}

/// What goes to the share sheet: text, files, or both. Checked by the back end before it comes here.
#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outbound {
    pub text: Option<String>,
    pub files: Vec<OutboundFile>,
    /// Android's: the one type the send intent names for all of them.
    pub media_type: String,
    /// Android's chooser shows it.
    pub title: String,
}

/// A photo or video the picker copied into the app's own folder. Delete it when it is no longer needed.
#[derive(Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Picked {
    pub path: String,
    pub file_name: String,
    pub media_type: String,
    pub byte_count: u64,
}

/// What another app shared (Android): its text, and its files copied into the app's own folder.
#[derive(Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Incoming {
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub files: Vec<Picked>,
    /// Shared, but they could not be read or copied.
    #[serde(default)]
    pub failed: u32,
}

impl std::fmt::Debug for Incoming {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Incoming")
    }
}

/// What the picker gave, in the order picked.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedMedia {
    pub files: Vec<Picked>,
    /// Picked, but they could not be read or copied.
    pub failed: u32,
}

/// How much of the photo library the app may read, after the system asked the user the first time.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LibraryAccess {
    /// All of it.
    Full,
    /// Only what the user chose (iOS 14, Android 14 and later).
    Limited,
    /// None: refused, or not allowed on this phone.
    Denied,
}

/// One of the newest photos and videos of the library, as the strip of the attach sheet shows it.
#[derive(Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentAsset {
    /// The library's own identifier (iOS `localIdentifier`, Android's `MediaStore` id). Never shown to the page.
    pub id: String,
    pub video: bool,
    /// A video's length.
    #[serde(default)]
    pub duration_ms: Option<u64>,
    /// A small square picture: `data:image/jpeg;base64,…`.
    pub thumbnail: String,
}

impl std::fmt::Debug for RecentAsset {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("RecentAsset")
    }
}

/// What `recent_media` found: the access the user gave, and the newest of what it lets the app see, newest first.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentMedia {
    pub access: LibraryAccess,
    #[serde(default)]
    pub items: Vec<RecentAsset>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum Error {
    #[error("only phones can do this")]
    Unsupported,
    /// Android: no other app takes it.
    #[error("no app takes what is shared")]
    NoTarget,
    /// The native side did not answer as agreed. Its text is dropped: it can name a file.
    #[error("the native share plugin failed")]
    Native,
    /// The user refused the photo library, now or earlier (iOS), or it needs more than add-only access (Android 9 and
    /// older, where the app asks for no storage permission).
    #[error("no access to the photo library")]
    Denied,
}

// The text and the paths stay out of logs.
impl std::fmt::Debug for OutboundFile {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("OutboundFile")
    }
}

impl std::fmt::Debug for Outbound {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Outbound")
    }
}

impl std::fmt::Debug for Picked {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Picked")
    }
}

/// The native side.
pub struct Share<R: Runtime> {
    #[cfg(mobile)]
    handle: tauri::plugin::PluginHandle<R>,
    #[cfg(not(mobile))]
    handle: std::marker::PhantomData<fn() -> R>,
}

impl<R: Runtime> Clone for Share<R> {
    fn clone(&self) -> Self {
        Self {
            handle: self.handle.clone(),
        }
    }
}

#[cfg(mobile)]
impl<R: Runtime> Share<R> {
    /// Opens the share sheet, and answers when it is gone: on iOS when the user is done with it, on Android when the app
    /// is in front again. True when the user chose where it went (iOS only; Android cannot say, and answers true).
    pub async fn share(&self, outbound: Outbound) -> Result<bool, Error> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Answer {
            completed: bool,
            #[serde(default)]
            no_target: bool,
        }
        let answer: Answer = self.call("share", outbound).await?;
        if answer.no_target {
            return Err(Error::NoTarget);
        }
        Ok(answer.completed)
    }

    /// The photo library's picker, for photos and videos, at most `limit`. Empty when the user picked nothing.
    pub async fn pick_media(&self, limit: u32) -> Result<PickedMedia, Error> {
        #[derive(Serialize)]
        struct Args {
            limit: u32,
        }
        self.call("pickMedia", Args { limit }).await
    }

    /// Adds a picture or a film to the photo library: on iOS with add-only access, which the system asks for the first time;
    /// on Android into MediaStore's Pictures or Movies, which needs no permission. `file` must stay until this answers.
    pub async fn save_to_photos(&self, file: OutboundFile) -> Result<(), Error> {
        #[derive(Deserialize)]
        struct Answer {
            saved: bool,
        }
        let answer: Answer = self.call("saveToPhotos", file).await?;
        if answer.saved {
            Ok(())
        } else {
            Err(Error::Denied)
        }
    }

    /// The newest `limit` photos and videos the app may see, newest first. The first time it is called the system asks the
    /// user for access to the library; after that it only reads what the user allowed.
    pub async fn recent_media(&self, limit: u32) -> Result<RecentMedia, Error> {
        #[derive(Serialize)]
        struct Args {
            limit: u32,
        }
        self.call("recentMedia", Args { limit }).await
    }

    /// Copies one photo or video of the library, by the id `recent_media` gave, as the picker copies what was picked.
    pub async fn take_recent(&self, id: String) -> Result<PickedMedia, Error> {
        #[derive(Serialize)]
        struct Args {
            id: String,
        }
        self.call("takeRecent", Args { id }).await
    }

    /// Sends what other apps share to `on_share` from now on, also what the app was started with. Android only.
    pub async fn listen_incoming(
        &self,
        on_share: impl Fn(Incoming) + Send + Sync + 'static,
    ) -> Result<(), Error> {
        if cfg!(not(target_os = "android")) {
            return Err(Error::Unsupported);
        }
        #[derive(Serialize)]
        struct Args {
            events: tauri::ipc::Channel<serde::de::IgnoredAny>,
        }
        let events = tauri::ipc::Channel::new(move |body| {
            if let Ok(incoming) = body.deserialize::<Incoming>() {
                on_share(incoming);
            }
            Ok(())
        });
        self.call("listenIncoming", Args { events }).await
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

/// A desktop system: no share sheet, and files are picked by the web view.
#[cfg(not(mobile))]
impl<R: Runtime> Share<R> {
    pub async fn share(&self, _outbound: Outbound) -> Result<bool, Error> {
        Err(Error::Unsupported)
    }

    pub async fn pick_media(&self, _limit: u32) -> Result<PickedMedia, Error> {
        Err(Error::Unsupported)
    }

    pub async fn save_to_photos(&self, _file: OutboundFile) -> Result<(), Error> {
        Err(Error::Unsupported)
    }

    pub async fn recent_media(&self, _limit: u32) -> Result<RecentMedia, Error> {
        Err(Error::Unsupported)
    }

    pub async fn take_recent(&self, _id: String) -> Result<PickedMedia, Error> {
        Err(Error::Unsupported)
    }

    pub async fn listen_incoming(
        &self,
        _on_share: impl Fn(Incoming) + Send + Sync + 'static,
    ) -> Result<(), Error> {
        Err(Error::Unsupported)
    }
}

pub trait ShareExt<R: Runtime> {
    fn share(&self) -> Share<R>;
}

impl<R: Runtime> ShareExt<R> for AppHandle<R> {
    fn share(&self) -> Share<R> {
        self.state::<Share<R>>().inner().clone()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("share")
        .setup(|app, _api| {
            #[cfg(target_os = "android")]
            let handle = _api.register_android_plugin("chat.peoples.share", "SharePlugin")?;
            #[cfg(target_os = "ios")]
            let handle = _api.register_ios_plugin(init_plugin_share)?;
            #[cfg(not(mobile))]
            let handle = std::marker::PhantomData;
            app.manage(Share::<R> { handle });
            Ok(())
        })
        .build()
}
