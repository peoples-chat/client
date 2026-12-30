// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Components/WNPhotoSourcePicker.swift (the picked files the app copied),
// whitenoise-ios/whitenoise-ios/Core/ActivityShareSheet.swift, whitenoise-android's share/OutboundShare.kt and
// whitenoise-mac/whitenoise-mac/Views/MessengerShellView.swift (the composer's `.fileImporter`), as the core asks for
// them
//! The files the system hands the app and takes from it: the share sheet, the photo picker, the photo library, and a
//! computer's open panel. What is asked, and what is made of the answers, is decided in `api::share`, `media::share`
//! and `media::write`.
//!
//! The types here are what the system is given and answers with. The share plugin's native sides have types of the
//! same shape (plugins/share), and the app converts between the two.

use std::path::PathBuf;

use async_trait::async_trait;

use crate::{
    ipc::redact,
    media::share::{PhotoAccess, PickingKind},
};

/// A file for the share sheet or the photo library.
#[derive(Clone, PartialEq, Eq)]
pub struct OutboundFile {
    pub path: String,
    pub media_type: String,
    /// The name the receiving app sees.
    pub file_name: String,
}
redact!(OutboundFile);

/// What goes to the share sheet.
#[derive(Clone, PartialEq, Eq)]
pub struct Outbound {
    pub text: Option<String>,
    pub files: Vec<OutboundFile>,
    /// The one type the intent names (Android).
    pub media_type: String,
    /// Android's chooser shows it; iOS's sheet has none.
    pub title: String,
}
redact!(Outbound);

/// A photo or video the picker copied into the app.
#[derive(Clone, PartialEq, Eq)]
pub struct Picked {
    pub path: String,
    pub file_name: String,
    pub media_type: String,
    pub byte_count: u64,
}
redact!(Picked);

/// What a picker answered. Empty when the user picked nothing.
#[derive(Clone, Default, PartialEq, Eq)]
pub struct PickedMedia {
    pub files: Vec<Picked>,
    /// Picked, but not readable.
    pub failed: u32,
}
redact!(PickedMedia);

/// What another app shared with this one (Android).
#[derive(Clone, Default, PartialEq, Eq)]
pub struct Incoming {
    pub text: Option<String>,
    pub files: Vec<Picked>,
    /// Shared, but not readable.
    pub failed: u32,
}
redact!(Incoming);

/// One of the photo library's newest.
#[derive(Clone, PartialEq, Eq)]
pub struct RecentAsset {
    /// The library's id.
    pub id: String,
    pub video: bool,
    pub duration_ms: Option<u64>,
    /// `data:image/jpeg;base64,…`, a small square.
    pub thumbnail: String,
}
redact!(RecentAsset);

/// The photo library's newest, as far as the user lets the app see.
#[derive(Clone, PartialEq, Eq)]
pub struct RecentMedia {
    pub access: PhotoAccess,
    pub items: Vec<RecentAsset>,
}
redact!(RecentMedia);

/// Why the system did not do what it was asked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PickerError {
    /// Nothing of the kind here.
    Unsupported,
    /// Android: no other app takes the share.
    NoTarget,
    /// The system failed.
    Native,
    /// The user refused the photo library, or it needs more access than the app asks for.
    Denied,
}

/// The kinds of system, as far as sharing and picking go.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PickerSystem {
    /// iOS and Android.
    Phone,
    /// `photos_picker`: macOS 13 or later, which has `PHPickerViewController`.
    Mac { photos_picker: bool },
    /// Windows and Linux.
    OtherComputer,
}

/// What a computer's open panel gave.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OpenPanel {
    /// The files the user chose, in that order; none when the user closed the panel.
    Chosen(Vec<PathBuf>),
    /// No open panel here: a phone.
    Unsupported,
    /// The panel did not open.
    Failed,
}

/// Hears what was chosen in the Mac's Photos picker as soon as it closes, while the copies are made.
pub type OnChosen = Box<dyn FnOnce(Vec<PickingKind>) + Send>;

#[async_trait]
pub trait Picker: Send + Sync {
    fn system(&self) -> PickerSystem;

    /// Opens the computer's panel for several files with one of `extensions`. `filter_name` is what Windows and Linux
    /// show for the filter.
    async fn choose_files(&self, filter_name: String, extensions: Vec<&'static str>) -> OpenPanel;

    /// Opens the share sheet, and answers when it is gone. True when the user chose where it went (iOS only; Android
    /// cannot say, and answers true).
    async fn share(&self, outbound: Outbound) -> Result<bool, PickerError>;

    /// Adds a picture or film to the phone's photo library.
    async fn save_to_photos(&self, file: OutboundFile) -> Result<(), PickerError>;

    /// The system's picker of photos and videos, for at most `limit`. Each is copied into the app. On a Mac `chosen`
    /// hears what the user chose as soon as the picker closes; a phone's picker answers when it closes, and tells
    /// nothing before.
    async fn pick_media(&self, limit: u32, chosen: OnChosen) -> Result<PickedMedia, PickerError>;

    /// The Mac's Photos picker for one photo, without videos.
    async fn pick_photo(&self) -> Result<PickedMedia, PickerError>;

    /// The newest `limit` photos and videos of the phone's library. The first time, the system asks the user for
    /// access.
    async fn recent_media(&self, limit: u32) -> Result<RecentMedia, PickerError>;

    /// Copies one of the library's into the app, by the library's id, as the picker copies what was picked.
    async fn take_recent(&self, id: String) -> Result<PickedMedia, PickerError>;
}

/// A computer with no sheet, no picker, no library and no panel: a test's.
pub struct NoPicker;

#[async_trait]
impl Picker for NoPicker {
    fn system(&self) -> PickerSystem {
        PickerSystem::OtherComputer
    }

    async fn choose_files(&self, _: String, _: Vec<&'static str>) -> OpenPanel {
        OpenPanel::Unsupported
    }

    async fn share(&self, _: Outbound) -> Result<bool, PickerError> {
        Err(PickerError::Unsupported)
    }

    async fn save_to_photos(&self, _: OutboundFile) -> Result<(), PickerError> {
        Err(PickerError::Unsupported)
    }

    async fn pick_media(&self, _: u32, _: OnChosen) -> Result<PickedMedia, PickerError> {
        Err(PickerError::Unsupported)
    }

    async fn pick_photo(&self) -> Result<PickedMedia, PickerError> {
        Err(PickerError::Unsupported)
    }

    async fn recent_media(&self, _: u32) -> Result<RecentMedia, PickerError> {
        Err(PickerError::Unsupported)
    }

    async fn take_recent(&self, _: String) -> Result<PickedMedia, PickerError> {
        Err(PickerError::Unsupported)
    }
}

/// A system that answers as it was told to, and keeps what it was asked.
#[cfg(any(test, feature = "test-support"))]
pub mod testing {
    use std::sync::{Mutex, PoisonError};

    use super::*;

    /// Every answer is a field. As it is made, it is a computer with nothing, as `NoPicker`.
    pub struct Scripted {
        pub system: PickerSystem,
        pub panel: OpenPanel,
        pub shared: Result<bool, PickerError>,
        pub saved: Result<(), PickerError>,
        /// What the picker, the Mac's photo picker and the library's copy answer.
        pub picked: Result<PickedMedia, PickerError>,
        /// What the picker tells as chosen before it answers. Nothing when empty.
        pub chosen: Vec<PickingKind>,
        pub recent: Result<RecentMedia, PickerError>,
        /// What it was asked, in that order.
        pub asked: Mutex<Vec<String>>,
    }

    impl Default for Scripted {
        fn default() -> Self {
            Self {
                system: PickerSystem::OtherComputer,
                panel: OpenPanel::Unsupported,
                shared: Err(PickerError::Unsupported),
                saved: Err(PickerError::Unsupported),
                picked: Err(PickerError::Unsupported),
                chosen: Vec::new(),
                recent: Err(PickerError::Unsupported),
                asked: Mutex::default(),
            }
        }
    }

    impl Scripted {
        fn heard(&self, what: String) {
            let mut asked = self.asked.lock().unwrap_or_else(PoisonError::into_inner);
            asked.push(what);
        }

        pub fn asked(&self) -> Vec<String> {
            let asked = self.asked.lock().unwrap_or_else(PoisonError::into_inner);
            asked.clone()
        }
    }

    #[async_trait]
    impl Picker for Scripted {
        fn system(&self) -> PickerSystem {
            self.system
        }

        async fn choose_files(&self, filter: String, extensions: Vec<&'static str>) -> OpenPanel {
            self.heard(format!("panel {filter}: {}", extensions.join(" ")));
            self.panel.clone()
        }

        async fn share(&self, outbound: Outbound) -> Result<bool, PickerError> {
            let files: Vec<&str> = outbound.files.iter().map(|f| f.path.as_str()).collect();
            self.heard(format!("share {} {}", outbound.media_type, files.join(" ")));
            self.shared
        }

        async fn save_to_photos(&self, file: OutboundFile) -> Result<(), PickerError> {
            self.heard(format!("save {} {}", file.media_type, file.path));
            self.saved
        }

        async fn pick_media(
            &self,
            limit: u32,
            chosen: OnChosen,
        ) -> Result<PickedMedia, PickerError> {
            self.heard(format!("pick {limit}"));
            if !self.chosen.is_empty() {
                chosen(self.chosen.clone());
            }
            self.picked.clone()
        }

        async fn pick_photo(&self) -> Result<PickedMedia, PickerError> {
            self.heard("pick photo".to_owned());
            self.picked.clone()
        }

        async fn recent_media(&self, limit: u32) -> Result<RecentMedia, PickerError> {
            self.heard(format!("recent {limit}"));
            self.recent.clone()
        }

        async fn take_recent(&self, id: String) -> Result<PickedMedia, PickerError> {
            self.heard(format!("take {id}"));
            self.picked.clone()
        }
    }
}
