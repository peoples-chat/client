// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-linux/app/tray.c and app/sdlrl/sdlrl.odin (the tray, Show, Quit, closing to
// it), whitenoise-mac/whitenoise-mac/Core/Notifications/MacLocalNotificationCenter.swift (posting, the click),
// DockBadgeController.swift and Core/Media/MediaDownloadPanels.swift (the panels), as the core asks for them
//! What a computer shows of the app besides its page: the system's notifications, the tray, the menu bar, the unread
//! badge, the panels that ask where a file goes, and the login items. What is shown, and when, is decided in
//! `session::desktop`, `notify::desktop` and `api::desktop`. A phone has none of it: its core is given no shell.

use std::path::PathBuf;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::{
    notify::desktop::ShownNotification,
    session::desktop::{
        launch_at_login::LaunchAtLoginService,
        menu::{DesktopLabels, MenuState},
    },
};

/// Which computer the app runs on. None on a phone.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DesktopSystem {
    Macos,
    Windows,
    Linux,
}

/// The tray's icon: the words of its menu, and what it says under the pointer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Tray {
    pub show: String,
    pub quit: String,
    pub tooltip: String,
}

/// The system did not show the notification.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NotShown;

/// What a click on a notification does, once the window is in front.
pub type OnClicked = Box<dyn FnOnce() + Send>;

#[async_trait]
pub trait DesktopShell: Send + Sync {
    fn system(&self) -> DesktopSystem;

    /// The app's name as the system shows it.
    fn app_name(&self) -> String;

    /// The user's folder for downloads, where the system has one.
    fn downloads(&self) -> Option<PathBuf>;

    /// The user's folder for documents, where the system has one.
    fn documents(&self) -> Option<PathBuf>;

    /// Shows a notification. A click on it brings the window to the front, and then calls `clicked`.
    fn show_notification(
        &self,
        shown: &ShownNotification,
        clicked: OnClicked,
    ) -> Result<(), NotShown>;

    /// The tray's icon: there with `tray`, gone without. A window that was hidden in it comes back when it goes.
    fn tray(&self, tray: Option<Tray>);

    /// What the tray's icon says under the pointer, while it is there.
    fn tray_tooltip(&self, tooltip: String);

    /// The menu bar, where the system gives the app one (a Mac).
    fn menu_bar(&self, labels: &DesktopLabels, state: MenuState);

    /// The unread total where the system shows it: the Dock's badge, or the window's title. None takes it away.
    fn badge(&self, label: Option<String>);

    /// Asks for a folder, opened in `open_in`. None when the user closed the panel.
    async fn choose_folder(&self, title: String, open_in: Option<PathBuf>) -> Option<PathBuf>;

    /// The save panel, offering `name` in `open_in`. None when the user closed it.
    async fn choose_file(&self, name: String, open_in: Option<PathBuf>) -> Option<PathBuf>;

    /// The system's login items.
    fn login_items(&self) -> &dyn LaunchAtLoginService;
}

/// A computer that answers as it was told to, and keeps what it was asked.
#[cfg(any(test, feature = "test-support"))]
pub mod testing {
    use std::sync::{Mutex, PoisonError};

    use super::*;
    use crate::session::desktop::launch_at_login::Failed;

    /// Every answer is a field. As it is made: a Linux computer without folders, whose panels are closed and whose
    /// login items work.
    pub struct Scripted {
        pub system: DesktopSystem,
        pub downloads: Option<PathBuf>,
        pub documents: Option<PathBuf>,
        pub shows: Result<(), NotShown>,
        /// What the folder panel answers.
        pub folder: Option<PathBuf>,
        /// What the save panel answers. A name alone is put in the folder the panel was opened in.
        pub file: Option<PathBuf>,
        /// Whether the login items can be read and changed.
        pub login_items_work: bool,
        pub starts_at_login: Mutex<bool>,
        /// What it was asked, in that order.
        pub asked: Mutex<Vec<String>>,
        /// The clicks that wait, oldest first.
        pub clicks: Mutex<Vec<OnClicked>>,
    }

    impl Default for Scripted {
        fn default() -> Self {
            Self {
                system: DesktopSystem::Linux,
                downloads: None,
                documents: None,
                shows: Ok(()),
                folder: None,
                file: None,
                login_items_work: true,
                starts_at_login: Mutex::default(),
                asked: Mutex::default(),
                clicks: Mutex::default(),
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

        /// What it was asked since the last time, in that order.
        pub fn take_asked(&self) -> Vec<String> {
            let mut asked = self.asked.lock().unwrap_or_else(PoisonError::into_inner);
            std::mem::take(&mut asked)
        }

        /// The user clicks the oldest notification that waits. False when none does.
        pub fn click(&self) -> bool {
            let clicked = {
                let mut clicks = self.clicks.lock().unwrap_or_else(PoisonError::into_inner);
                (!clicks.is_empty()).then(|| clicks.remove(0))
            };
            clicked.map(|clicked| clicked()).is_some()
        }
    }

    fn shown(path: &Option<PathBuf>) -> String {
        path.as_ref()
            .map_or_else(|| "-".to_owned(), |path| path.display().to_string())
    }

    #[async_trait]
    impl DesktopShell for Scripted {
        fn system(&self) -> DesktopSystem {
            self.system
        }

        fn app_name(&self) -> String {
            "peoples.chat".to_owned()
        }

        fn downloads(&self) -> Option<PathBuf> {
            self.downloads.clone()
        }

        fn documents(&self) -> Option<PathBuf> {
            self.documents.clone()
        }

        fn show_notification(
            &self,
            shown: &ShownNotification,
            clicked: OnClicked,
        ) -> Result<(), NotShown> {
            self.heard(format!(
                "notification {}: {} / {}",
                shown.identifier, shown.title, shown.body
            ));
            self.shows?;
            let mut clicks = self.clicks.lock().unwrap_or_else(PoisonError::into_inner);
            clicks.push(clicked);
            Ok(())
        }

        fn tray(&self, tray: Option<Tray>) {
            self.heard(match tray {
                Some(tray) => format!("tray {} / {} / {}", tray.show, tray.quit, tray.tooltip),
                None => "no tray".to_owned(),
            });
        }

        fn tray_tooltip(&self, tooltip: String) {
            self.heard(format!("tooltip {tooltip}"));
        }

        fn menu_bar(&self, labels: &DesktopLabels, state: MenuState) {
            self.heard(format!("menu {} {state:?}", labels.file));
        }

        fn badge(&self, label: Option<String>) {
            self.heard(format!("badge {}", label.as_deref().unwrap_or("-")));
        }

        async fn choose_folder(&self, title: String, open_in: Option<PathBuf>) -> Option<PathBuf> {
            self.heard(format!("folder panel {title} in {}", shown(&open_in)));
            self.folder.clone()
        }

        async fn choose_file(&self, name: String, open_in: Option<PathBuf>) -> Option<PathBuf> {
            self.heard(format!("save panel {name} in {}", shown(&open_in)));
            let file = self.file.clone()?;
            Some(match open_in {
                Some(folder) if file.is_relative() => folder.join(file),
                _ => file,
            })
        }

        fn login_items(&self) -> &dyn LaunchAtLoginService {
            self
        }
    }

    impl LaunchAtLoginService for Scripted {
        fn is_enabled(&self) -> Result<bool, Failed> {
            if !self.login_items_work {
                return Err(Failed);
            }
            Ok(*self
                .starts_at_login
                .lock()
                .unwrap_or_else(PoisonError::into_inner))
        }

        fn register(&self) -> Result<(), Failed> {
            self.set(true)
        }

        fn unregister(&self) -> Result<(), Failed> {
            self.set(false)
        }
    }

    impl Scripted {
        fn set(&self, enabled: bool) -> Result<(), Failed> {
            if !self.login_items_work {
                return Err(Failed);
            }
            self.heard(format!("login item {enabled}"));
            *self
                .starts_at_login
                .lock()
                .unwrap_or_else(PoisonError::into_inner) = enabled;
            Ok(())
        }
    }
}
