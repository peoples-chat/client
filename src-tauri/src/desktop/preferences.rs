// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-linux/app/settings.odin (minimize_tray, start_in_tray) and
// whitenoise-mac/whitenoise-mac/Core/Media/MediaDownloadDestination.swift (the folder, always asking)
//! The computer's own choices, in `desktop-preferences.json` beside MDK's folder. Every one is off until the user turns it
//! on, as in White Noise. Launch at login is the system's, not kept here.

use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
};

use serde::{Deserialize, Serialize};
use specta::Type;

const FILE_NAME: &str = "desktop-preferences.json";

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StoredDesktopPreferences {
    pub close_to_tray: bool,
    pub start_in_tray: bool,
    /// None: Downloads.
    pub save_folder: Option<PathBuf>,
    pub always_ask_where_to_save: bool,
}

/// The choices as the settings show them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPreferences {
    pub close_to_tray: bool,
    pub start_in_tray: bool,
    /// Where downloads go now: the chosen folder, else Downloads. None when neither is there.
    pub save_folder: Option<String>,
    /// Whether that is a folder the user chose.
    pub save_folder_chosen: bool,
    pub always_ask_where_to_save: bool,
}

/// One writer at a time: a change reads the file, changes it and writes it.
static WRITER: Mutex<()> = Mutex::new(());

pub struct DesktopPreferencesStore {
    path: PathBuf,
}

impl DesktopPreferencesStore {
    pub fn in_folder(folder: &Path) -> Self {
        Self {
            path: folder.join(FILE_NAME),
        }
    }

    /// A file that is not there or cannot be read is the defaults: everything off.
    pub fn read(&self) -> StoredDesktopPreferences {
        fs::read(&self.path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    pub fn change(
        &self,
        change: impl FnOnce(&mut StoredDesktopPreferences),
    ) -> io::Result<StoredDesktopPreferences> {
        let _writer = WRITER.lock().unwrap_or_else(PoisonError::into_inner);
        let mut stored = self.read();
        change(&mut stored);
        let bytes = serde_json::to_vec_pretty(&stored).map_err(io::Error::other)?;
        if let Some(folder) = self.path.parent() {
            fs::create_dir_all(folder)?;
        }
        // Written beside it and moved over it, so a crash leaves the old file or the new one.
        let partial = self.path.with_extension("json.partial");
        fs::write(&partial, bytes)?;
        fs::rename(&partial, &self.path)?;
        Ok(stored)
    }
}

impl StoredDesktopPreferences {
    pub fn shown(&self, downloads: Option<&Path>) -> DesktopPreferences {
        let folder = super::save::resolve_destination(self.save_folder.as_deref(), downloads)
            // A chosen folder that is not there now is still shown: it is what downloads wait for.
            .or_else(|| self.save_folder.clone());
        DesktopPreferences {
            close_to_tray: self.close_to_tray,
            start_in_tray: self.start_in_tray,
            save_folder: folder.map(|folder| folder.to_string_lossy().into_owned()),
            save_folder_chosen: self.save_folder.is_some(),
            always_ask_where_to_save: self.always_ask_where_to_save,
        }
    }

    /// The tray is there while either of its choices is on.
    pub fn wants_tray(&self) -> bool {
        self.close_to_tray || self.start_in_tray
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn everything_is_off_until_chosen_and_a_choice_is_kept() {
        let folder = tempfile::tempdir().expect("folder");
        let store = DesktopPreferencesStore::in_folder(folder.path());
        let first = store.read();
        assert_eq!(first, StoredDesktopPreferences::default());
        assert!(!first.wants_tray());
        store
            .change(|stored| stored.close_to_tray = true)
            .expect("write");
        let again = DesktopPreferencesStore::in_folder(folder.path()).read();
        assert!(again.close_to_tray && again.wants_tray() && !again.start_in_tray);
    }

    #[test]
    fn a_file_that_cannot_be_read_is_the_defaults_and_is_replaced() {
        let folder = tempfile::tempdir().expect("folder");
        fs::write(folder.path().join(FILE_NAME), b"{not json").expect("write");
        let store = DesktopPreferencesStore::in_folder(folder.path());
        assert_eq!(store.read(), StoredDesktopPreferences::default());
        store
            .change(|stored| stored.always_ask_where_to_save = true)
            .expect("write");
        assert!(store.read().always_ask_where_to_save);
    }

    #[test]
    fn the_folder_shown_is_the_chosen_one_else_downloads() {
        let folder = tempfile::tempdir().expect("folder");
        let downloads = folder.path().join("Downloads");
        let stored = StoredDesktopPreferences::default();
        let shown = stored.shown(Some(&downloads));
        assert_eq!(
            shown.save_folder.as_deref(),
            Some(downloads.to_string_lossy().as_ref())
        );
        assert!(!shown.save_folder_chosen);
        let chosen = StoredDesktopPreferences {
            save_folder: Some(folder.path().join("gone")),
            ..Default::default()
        };
        let shown = chosen.shown(Some(&downloads));
        assert!(shown.save_folder_chosen);
        assert!(shown.save_folder.expect("folder").ends_with("gone"));
    }
}
