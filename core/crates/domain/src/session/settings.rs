// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/MediaQuality.swift (MediaQualityStore),
// whitenoise-ios/whitenoise-ios/Conversation/GiphyRemoteMedia.swift (RemoteGIFLoadingStore),
// whitenoise-ios/whitenoise-ios/Chats/NewGroupSetupView.swift (RetentionPresetPickerView: the times a new chat can
// start with) and whitenoise-ios/whitenoise-ios/Onboarding/WelcomeView.swift (hasAcceptedTerms)
//! The device's settings that change what the app does, in `settings.json` beside MDK's folder
//! (docs/core-split/README.md, C8). They are the device's, for every profile on it, and they outlive the page: the
//! core can read them, which it cannot while the web view's storage has them. Until 0.1.16 that storage had them, and
//! `import` takes them over from it once (C9).

use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
};

use pc_media::quality::MediaQuality;
use serde::{Deserialize, Serialize};
use specta::Type;
use tokio::sync::watch;

const FILE_NAME: &str = "settings.json";

/// The times a new chat can start with, in seconds: off, and the new group's presets.
pub const DEFAULT_TIMERS: [u32; 8] = [
    0,
    30,
    5 * 60,
    3600,
    8 * 3600,
    86_400,
    7 * 86_400,
    30 * 86_400,
];

/// The device's settings. Each is off, or at its lowest, until the user chooses otherwise.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct DeviceSettings {
    /// Calls can be started here. A call from somebody else rings either way.
    pub calls_enabled: bool,
    /// The disappearing time new chats and groups start with: one of `DEFAULT_TIMERS`. 0: none.
    pub default_timer_seconds: u32,
    /// A chat that is muted is archived too.
    pub keep_muted_archived: bool,
    /// How much the pictures and the sound the user sends are compressed.
    pub send_quality: MediaQuality,
    /// GIFs at GIPHY are loaded without asking, so GIPHY learns of each one that is shown.
    pub loads_remote_gifs: bool,
    /// The profile wall, which is still being built, shows here (docs/wall-plan.md).
    pub wall_enabled: bool,
    /// The terms were agreed to, for every profile of this installation.
    pub accepted_terms: bool,
}

/// The settings changed: whoever follows them reads them again.
#[derive(Clone)]
pub struct SettingsChanges(watch::Sender<()>);

impl Default for SettingsChanges {
    fn default() -> Self {
        Self(watch::channel(()).0)
    }
}

impl SettingsChanges {
    pub fn tell(&self) {
        self.0.send_replace(());
    }

    pub fn follow(&self) -> watch::Receiver<()> {
        self.0.subscribe()
    }
}

/// How long the app may stay unlocked after it was left, in seconds.
pub const GRACE_PERIODS: [u32; 4] = [0, 60, 300, 900];

/// The app lock's part of the file. It is not among the settings a page may change as it likes: the lock changes it,
/// once the owner is proven (`session::lock`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LockSettings {
    pub enabled: bool,
    /// One of `GRACE_PERIODS`.
    pub grace_seconds: u32,
    /// The screens are kept out of the app switcher and of recordings. On until turned off, as m-privacy draws it
    /// (Brian, 2026-12-02: the design's defaults). White Noise starts it off.
    pub hide_content: bool,
}

impl Default for LockSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            grace_seconds: 0,
            hide_content: true,
        }
    }
}

/// The file: the settings at its top, as the first version wrote them, and the lock's beside them.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Stored {
    #[serde(flatten)]
    settings: DeviceSettings,
    app_lock: LockSettings,
    /// An erase of everything was begun, and is not finished (`AppDataErasureState`).
    erasing: bool,
    session: SessionChoice,
}

/// Which account the app opens with (session/root/): the user's last choice, or that they choose when it starts.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SessionChoice {
    pub active_account_ref: Option<String>,
    /// After signing out of the active account the user chooses the next one, also after a restart.
    pub choose_profile: bool,
}

/// What to change: every field that is given, and nothing else.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct DeviceSettingsChange {
    pub calls_enabled: Option<bool>,
    pub default_timer_seconds: Option<u32>,
    pub keep_muted_archived: Option<bool>,
    pub send_quality: Option<MediaQuality>,
    pub loads_remote_gifs: Option<bool>,
    pub wall_enabled: Option<bool>,
    pub accepted_terms: Option<bool>,
}

/// Why a setting was not changed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SettingsErrorCode {
    /// The time is none a new chat can start with. Nothing changed.
    UnknownTimer,
    /// The settings could not be written. Nothing changed.
    NotSaved,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct SettingsError {
    pub code: SettingsErrorCode,
}

impl From<io::Error> for SettingsError {
    fn from(_: io::Error) -> Self {
        Self {
            code: SettingsErrorCode::NotSaved,
        }
    }
}

/// One thing the web view's storage holds: a key and its text.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct WebStorageEntry {
    pub key: String,
    pub value: String,
}

/// Reads a value of the web view's storage into the file.
type Read = fn(&mut Stored, &str);

/// The keys of the web view's storage whose values are the core's now, each read as the front end read it.
const IMPORTED: [(&str, Read); 13] = [
    ("calls.enabled", |stored, value| {
        stored.settings.calls_enabled = value == "true";
    }),
    ("chats.defaultTimerSeconds", |stored, value| {
        // Anything but a time a new chat can start with was read as none.
        let seconds = value.parse().unwrap_or(0);
        stored.settings.default_timer_seconds = if DEFAULT_TIMERS.contains(&seconds) {
            seconds
        } else {
            0
        };
    }),
    ("chats.keepMutedArchived", |stored, value| {
        stored.settings.keep_muted_archived = value == "true";
    }),
    ("media.sendQuality", |stored, value| {
        // White Noise's older names stay readable: `original` is High, `low` Standard.
        stored.settings.send_quality = match value {
            "high" | "original" => MediaQuality::High,
            _ => MediaQuality::Standard,
        };
    }),
    ("media.automaticallyLoadRemoteGIFs", |stored, value| {
        stored.settings.loads_remote_gifs = value == "true";
    }),
    ("wall.enabled", |stored, value| {
        stored.settings.wall_enabled = value == "true";
    }),
    ("welcome.hasAcceptedTerms", |stored, _| {
        // That the key was there said it, whatever it held.
        stored.settings.accepted_terms = true;
    }),
    ("marmot.appLock.enabled", |stored, value| {
        stored.app_lock.enabled = value == "true";
    }),
    ("marmot.appLock.gracePeriod", |stored, value| {
        // Anything unknown is the shortest.
        let seconds = value.parse().unwrap_or(0);
        stored.app_lock.grace_seconds = if GRACE_PERIODS.contains(&seconds) {
            seconds
        } else {
            0
        };
    }),
    ("marmot.blockScreenshots", |stored, value| {
        stored.app_lock.hide_content = value != "false";
    }),
    ("marmot.appDataErasurePending", |stored, _| {
        // That the key was there said it, whatever it held.
        stored.erasing = true;
    }),
    ("marmot.activeAccountRef", |stored, value| {
        stored.session.active_account_ref = Some(value.to_owned());
    }),
    ("marmot.chooseProfileAfterSignOut", |stored, _| {
        // That the key was there said it, whatever it held.
        stored.session.choose_profile = true;
    }),
];

/// The keys among them that are the app lock's: when one was taken over, the lock reads its part again.
pub const LOCK_KEYS: [&str; 3] = [
    "marmot.appLock.enabled",
    "marmot.appLock.gracePeriod",
    "marmot.blockScreenshots",
];

/// One writer at a time: a change reads the file, changes it and writes it.
static WRITER: Mutex<()> = Mutex::new(());

/// The settings' file. A core without a folder for the device keeps none: it answers the defaults, and a change is
/// not saved.
pub struct SettingsStore {
    path: Option<PathBuf>,
}

impl SettingsStore {
    pub fn in_folder(folder: Option<&Path>) -> Self {
        Self {
            path: folder.map(|folder| folder.join(FILE_NAME)),
        }
    }

    /// A file that is not there or cannot be read is the defaults.
    pub fn read(&self) -> DeviceSettings {
        self.stored().settings
    }

    /// The app lock's part. A file that cannot be read is a device without the lock: it could not be opened again
    /// by a lock nobody can turn off.
    pub fn lock(&self) -> LockSettings {
        self.stored().app_lock
    }

    /// Changes the app lock's part, and answers it as it is then.
    pub fn change_lock(&self, change: impl FnOnce(&mut LockSettings)) -> io::Result<LockSettings> {
        Ok(self.write(|stored| change(&mut stored.app_lock))?.app_lock)
    }

    fn stored(&self) -> Stored {
        let bytes = self.path.as_ref().and_then(|path| fs::read(path).ok());
        bytes
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    /// Changes what `change` names, and answers the settings as they are then.
    pub fn change(&self, change: DeviceSettingsChange) -> Result<DeviceSettings, SettingsError> {
        if let Some(seconds) = change.default_timer_seconds
            && !DEFAULT_TIMERS.contains(&seconds)
        {
            return Err(SettingsError {
                code: SettingsErrorCode::UnknownTimer,
            });
        }
        let changed = self.write(|stored| {
            let settings = &mut stored.settings;
            let DeviceSettingsChange {
                calls_enabled,
                default_timer_seconds,
                keep_muted_archived,
                send_quality,
                loads_remote_gifs,
                wall_enabled,
                accepted_terms,
            } = change;
            settings.calls_enabled = calls_enabled.unwrap_or(settings.calls_enabled);
            settings.default_timer_seconds =
                default_timer_seconds.unwrap_or(settings.default_timer_seconds);
            settings.keep_muted_archived =
                keep_muted_archived.unwrap_or(settings.keep_muted_archived);
            settings.send_quality = send_quality.unwrap_or(settings.send_quality);
            settings.loads_remote_gifs = loads_remote_gifs.unwrap_or(settings.loads_remote_gifs);
            settings.wall_enabled = wall_enabled.unwrap_or(settings.wall_enabled);
            settings.accepted_terms = accepted_terms.unwrap_or(settings.accepted_terms);
        })?;
        Ok(changed.settings)
    }

    /// Takes over what the web view's storage holds of the settings, and answers the keys it has now: the page deletes
    /// those, and keeps every other. A key that is handed over again is taken again, so a page that was closed before
    /// it deleted loses nothing.
    pub fn import(&self, entries: &[WebStorageEntry]) -> Result<Vec<String>, SettingsError> {
        let known = |entry: &&WebStorageEntry| IMPORTED.iter().any(|(key, _)| *key == entry.key);
        let taken: Vec<_> = entries.iter().filter(known).collect();
        if taken.is_empty() {
            return Ok(Vec::new());
        }
        self.write(|stored| {
            for entry in &taken {
                for (key, read) in IMPORTED {
                    if key == entry.key {
                        read(stored, &entry.value);
                    }
                }
            }
        })?;
        Ok(taken.into_iter().map(|entry| entry.key.clone()).collect())
    }

    /// Which account the app opens with. A file that cannot be read says nothing was chosen.
    pub fn session_choice(&self) -> SessionChoice {
        self.stored().session
    }

    /// A core without a folder keeps it in memory only (session/root/).
    pub fn set_session_choice(&self, choice: SessionChoice) -> io::Result<()> {
        self.write(|stored| stored.session = choice).map(drop)
    }

    /// Whether an erase of everything was begun and is not finished. A file that cannot be read says none was.
    pub fn erasing(&self) -> bool {
        self.stored().erasing
    }

    /// An erase of everything begins, or is finished.
    pub fn set_erasing(&self, erasing: bool) -> io::Result<()> {
        if !erasing && !self.erasing() {
            // Nothing to write: a device without a file keeps none.
            return Ok(());
        }
        self.write(|stored| stored.erasing = erasing).map(drop)
    }

    /// Every setting is as on a new device again, as White Noise's `eraseAppData` resets its preferences: the file
    /// goes. Only that an erase is under way stays, until the erase is finished.
    pub fn clear(&self) -> io::Result<()> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        if self.erasing() {
            let erasing = |stored: &mut Stored| {
                *stored = Stored {
                    erasing: true,
                    ..Stored::default()
                };
            };
            return self.write(erasing).map(drop);
        }
        let _writer = WRITER.lock().unwrap_or_else(PoisonError::into_inner);
        match fs::remove_file(path) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }

    fn write(&self, change: impl FnOnce(&mut Stored)) -> io::Result<Stored> {
        let path = self.path.as_ref().ok_or(io::ErrorKind::Unsupported)?;
        let _writer = WRITER.lock().unwrap_or_else(PoisonError::into_inner);
        let mut settings = self.stored();
        change(&mut settings);
        let bytes = serde_json::to_vec_pretty(&settings).map_err(io::Error::other)?;
        if let Some(folder) = path.parent() {
            fs::create_dir_all(folder)?;
        }
        // Written beside it and moved over it, so a crash leaves the old file or the new one.
        let partial = path.with_extension("json.partial");
        fs::write(&partial, bytes)?;
        fs::rename(&partial, path)?;
        Ok(settings)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(key: &str, value: &str) -> WebStorageEntry {
        WebStorageEntry {
            key: key.to_owned(),
            value: value.to_owned(),
        }
    }

    #[test]
    fn everything_is_off_until_chosen_and_a_choice_is_kept() {
        let folder = tempfile::tempdir().expect("folder");
        let store = SettingsStore::in_folder(Some(folder.path()));
        assert_eq!(store.read(), DeviceSettings::default());
        assert_eq!(store.read().send_quality, MediaQuality::Standard);
        let change = DeviceSettingsChange {
            calls_enabled: Some(true),
            default_timer_seconds: Some(3600),
            ..DeviceSettingsChange::default()
        };
        let changed = store.change(change).expect("saved");
        assert!(changed.calls_enabled && changed.default_timer_seconds == 3600);
        // Another change leaves those alone.
        let change = DeviceSettingsChange {
            send_quality: Some(MediaQuality::High),
            ..DeviceSettingsChange::default()
        };
        store.change(change).expect("saved");
        let again = SettingsStore::in_folder(Some(folder.path())).read();
        let expected = DeviceSettings {
            calls_enabled: true,
            default_timer_seconds: 3600,
            send_quality: MediaQuality::High,
            ..DeviceSettings::default()
        };
        assert_eq!(again, expected);
    }

    #[test]
    fn cleared_they_are_a_new_device_s_and_clearing_nothing_is_no_failure() {
        let folder = tempfile::tempdir().expect("folder");
        let store = SettingsStore::in_folder(Some(folder.path()));
        store.clear().expect("nothing to clear");
        let change = DeviceSettingsChange {
            loads_remote_gifs: Some(true),
            ..DeviceSettingsChange::default()
        };
        store.change(change).expect("saved");
        store.clear().expect("cleared");
        assert_eq!(store.read(), DeviceSettings::default());
        assert!(!folder.path().join(FILE_NAME).exists());
        SettingsStore::in_folder(None).clear().expect("no folder");
    }

    #[test]
    fn an_erase_that_was_begun_stays_owed_over_a_restart_and_a_clear_until_it_is_finished() {
        let folder = tempfile::tempdir().expect("folder");
        let store = SettingsStore::in_folder(Some(folder.path()));
        assert!(!store.erasing());
        // Finishing none writes nothing.
        store.set_erasing(false).expect("nothing to write");
        assert!(!folder.path().join(FILE_NAME).exists());

        let change = DeviceSettingsChange {
            calls_enabled: Some(true),
            ..DeviceSettingsChange::default()
        };
        store.change(change).expect("saved");
        store.set_erasing(true).expect("marked");
        assert!(SettingsStore::in_folder(Some(folder.path())).erasing());
        assert!(store.read().calls_enabled);
        // The erase makes the settings a new device's, and is still owed.
        store.clear().expect("cleared");
        assert_eq!(store.read(), DeviceSettings::default());
        assert_eq!(store.lock(), LockSettings::default());
        assert!(SettingsStore::in_folder(Some(folder.path())).erasing());
        store.set_erasing(false).expect("finished");
        assert!(!store.erasing());

        // 0.1.16 kept the mark in the web view's storage: that the key was there said it.
        let mark = [entry("marmot.appDataErasurePending", "true")];
        assert_eq!(
            store.import(&mark).expect("imported"),
            ["marmot.appDataErasurePending"]
        );
        assert!(store.erasing());

        // A core without a folder keeps no mark.
        let nowhere = SettingsStore::in_folder(None);
        assert!(nowhere.set_erasing(true).is_err());
        nowhere.set_erasing(false).expect("nothing to write");
        assert!(!nowhere.erasing());
    }

    #[test]
    fn a_time_no_new_chat_can_start_with_is_refused_and_nothing_changes() {
        let folder = tempfile::tempdir().expect("folder");
        let store = SettingsStore::in_folder(Some(folder.path()));
        let change = DeviceSettingsChange {
            calls_enabled: Some(true),
            default_timer_seconds: Some(45),
            ..DeviceSettingsChange::default()
        };
        let refused = store.change(change).expect_err("refused");
        assert_eq!(refused.code, SettingsErrorCode::UnknownTimer);
        assert_eq!(store.read(), DeviceSettings::default());
    }

    #[test]
    fn a_file_that_cannot_be_read_is_the_defaults_and_is_replaced() {
        let folder = tempfile::tempdir().expect("folder");
        fs::write(folder.path().join(FILE_NAME), b"{not json").expect("write");
        let store = SettingsStore::in_folder(Some(folder.path()));
        assert_eq!(store.read(), DeviceSettings::default());
        let change = DeviceSettingsChange {
            keep_muted_archived: Some(true),
            ..DeviceSettingsChange::default()
        };
        store.change(change).expect("saved");
        assert!(store.read().keep_muted_archived);
    }

    #[test]
    fn a_core_without_a_folder_answers_the_defaults_and_saves_nothing() {
        let store = SettingsStore::in_folder(None);
        assert_eq!(store.read(), DeviceSettings::default());
        let change = DeviceSettingsChange {
            calls_enabled: Some(true),
            ..DeviceSettingsChange::default()
        };
        let refused = store.change(change).expect_err("not saved");
        assert_eq!(refused.code, SettingsErrorCode::NotSaved);
    }

    /// Each key of 0.1.16's storage, with the values the front end wrote and read (C9).
    #[test]
    fn what_the_web_view_kept_is_taken_over_as_the_front_end_read_it() {
        let folder = tempfile::tempdir().expect("folder");
        let store = SettingsStore::in_folder(Some(folder.path()));
        let kept = [
            entry("calls.enabled", "true"),
            entry("chats.defaultTimerSeconds", "86400"),
            entry("chats.keepMutedArchived", "true"),
            entry("media.sendQuality", "original"),
            entry("media.automaticallyLoadRemoteGIFs", "true"),
            entry("wall.enabled", "true"),
            entry("welcome.hasAcceptedTerms", "true"),
            // The session's (W-1, W-2).
            entry("marmot.activeAccountRef", "npub1"),
            entry("marmot.chooseProfileAfterSignOut", "true"),
            // The page's own, which stays there.
            entry("appearance.theme", "dark"),
        ];
        let taken = store.import(&kept).expect("taken");
        let keys: Vec<_> = kept[..9].iter().map(|entry| entry.key.clone()).collect();
        assert_eq!(taken, keys);
        let expected = DeviceSettings {
            calls_enabled: true,
            default_timer_seconds: 86_400,
            keep_muted_archived: true,
            send_quality: MediaQuality::High,
            loads_remote_gifs: true,
            wall_enabled: true,
            accepted_terms: true,
        };
        assert_eq!(store.read(), expected);
        let choice = SessionChoice {
            active_account_ref: Some("npub1".to_owned()),
            choose_profile: true,
        };
        assert_eq!(store.session_choice(), choice);
    }

    #[test]
    fn a_value_the_front_end_read_as_off_is_taken_as_off() {
        let folder = tempfile::tempdir().expect("folder");
        let store = SettingsStore::in_folder(Some(folder.path()));
        let kept = [
            entry("calls.enabled", "yes"),
            entry("wall.enabled", "1"),
            entry("chats.defaultTimerSeconds", "45"),
            entry("media.sendQuality", "low"),
        ];
        assert_eq!(store.import(&kept).expect("taken").len(), 4);
        assert_eq!(store.read(), DeviceSettings::default());
    }

    #[test]
    fn nothing_of_the_settings_in_the_storage_writes_nothing() {
        let folder = tempfile::tempdir().expect("folder");
        let store = SettingsStore::in_folder(Some(folder.path()));
        let kept = [entry("appearance.theme", "dark")];
        assert_eq!(store.import(&kept), Ok(Vec::new()));
        assert!(!folder.path().join(FILE_NAME).exists());
        // Without a folder there is nowhere to take them to, and the page keeps them.
        let nowhere = SettingsStore::in_folder(None);
        let refused = nowhere.import(&[entry("calls.enabled", "true")]);
        assert_eq!(refused.expect_err("kept").code, SettingsErrorCode::NotSaved);
    }
}
