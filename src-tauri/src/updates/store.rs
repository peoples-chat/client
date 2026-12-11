// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/updates/AppUpdateRepository.kt
// (what a check leaves behind: the last success, the last attempt that failed).
//! The updater's choice and its last checks, in `updates.json` beside MDK's folder. Automatic checks are on until the user
//! turns them off (Brian's answer 2, 11 December 2026).

use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
};

use serde::{Deserialize, Serialize};

const FILE_NAME: &str = "updates.json";

const fn on() -> bool {
    true
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StoredUpdates {
    #[serde(default = "on")]
    pub automatic_checks: bool,
    /// Unix seconds of the last check that got an answer.
    pub last_success: Option<u64>,
    /// Unix seconds of the last check that failed, when it came after the last success.
    pub last_failure: Option<u64>,
}

impl Default for StoredUpdates {
    fn default() -> Self {
        Self {
            automatic_checks: true,
            last_success: None,
            last_failure: None,
        }
    }
}

impl StoredUpdates {
    pub fn succeeded(&mut self, at: u64) {
        self.last_success = Some(at);
        self.last_failure = None;
    }

    pub fn failed(&mut self, at: u64) {
        self.last_failure = Some(at);
    }
}

static WRITER: Mutex<()> = Mutex::new(());

pub struct UpdatesStore {
    path: PathBuf,
}

impl UpdatesStore {
    pub fn in_folder(folder: &Path) -> Self {
        Self {
            path: folder.join(FILE_NAME),
        }
    }

    /// A file that is not there or cannot be read is the defaults: automatic checks on, never checked.
    pub fn read(&self) -> StoredUpdates {
        fs::read(&self.path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    pub fn write(&self, stored: &StoredUpdates) -> io::Result<()> {
        let _writer = WRITER.lock().unwrap_or_else(PoisonError::into_inner);
        let bytes = serde_json::to_vec_pretty(stored).map_err(io::Error::other)?;
        if let Some(folder) = self.path.parent() {
            fs::create_dir_all(folder)?;
        }
        // Written beside it and moved over it, so a crash leaves the old file or the new one.
        let partial = self.path.with_extension("json.partial");
        fs::write(&partial, bytes)?;
        fs::rename(&partial, &self.path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn automatic_checks_are_on_until_turned_off_and_the_choice_is_kept() {
        let folder = tempfile::tempdir().expect("folder");
        let store = UpdatesStore::in_folder(folder.path());
        assert!(store.read().automatic_checks);
        assert_eq!(store.read(), StoredUpdates::default());
        let off = StoredUpdates {
            automatic_checks: false,
            ..StoredUpdates::default()
        };
        store.write(&off).expect("write");
        assert_eq!(UpdatesStore::in_folder(folder.path()).read(), off);
    }

    #[test]
    fn a_file_without_the_choice_or_that_cannot_be_read_has_checks_on() {
        let folder = tempfile::tempdir().expect("folder");
        fs::write(folder.path().join(FILE_NAME), br#"{"lastSuccess": 5}"#).expect("write");
        let store = UpdatesStore::in_folder(folder.path());
        assert_eq!(
            store.read(),
            StoredUpdates {
                automatic_checks: true,
                last_success: Some(5),
                last_failure: None
            }
        );
        fs::write(folder.path().join(FILE_NAME), b"{not json").expect("write");
        assert_eq!(store.read(), StoredUpdates::default());
    }

    #[test]
    fn a_success_clears_the_failure_before_it() {
        let mut stored = StoredUpdates::default();
        stored.failed(10);
        assert_eq!(stored.last_failure, Some(10));
        stored.succeeded(20);
        assert_eq!((stored.last_success, stored.last_failure), (Some(20), None));
        stored.failed(30);
        assert_eq!(
            (stored.last_success, stored.last_failure),
            (Some(20), Some(30))
        );
    }
}
