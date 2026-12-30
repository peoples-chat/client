// SPDX-License-Identifier: AGPL-3.0-only
//! The device's settings that change what the app does (`session/settings.rs`).

pub use crate::session::settings::{
    DeviceSettings, DeviceSettingsChange, SettingsError, WebStorageEntry,
};
use crate::{
    Core,
    people::nicknames::{self, Nicknames},
    session::settings::{LOCK_KEYS, SettingsStore},
};

crate::api! { $ settings as settings_api;
    /// The device's settings, for every profile on it.
    fn device_settings(core) -> DeviceSettings;
    /// Changes the settings that are given, and answers them all.
    fn set_device_settings(core, change: DeviceSettingsChange) -> Result<DeviceSettings, SettingsError>;
    /// Takes over what the web view's storage holds of the core's (0.1.16 kept it there), and answers the keys the
    /// core has now. The page deletes those. A lock that was on there is on and locked when this answers. The names
    /// given to others (`nicknames`) are among them.
    async fn import_web_storage(core, entries: Vec<WebStorageEntry>) -> Result<Vec<String>, SettingsError>;
}

fn store(core: &Core) -> SettingsStore {
    SettingsStore::in_folder(core.device_folder())
}

pub fn device_settings(core: &Core) -> DeviceSettings {
    store(core).read()
}

pub fn set_device_settings(
    core: &Core,
    change: DeviceSettingsChange,
) -> Result<DeviceSettings, SettingsError> {
    store(core).change(change)
}

pub async fn import_web_storage(
    core: &Core,
    entries: Vec<WebStorageEntry>,
) -> Result<Vec<String>, SettingsError> {
    let mut taken = store(core).import(&entries)?;
    if taken.iter().any(|key| LOCK_KEYS.contains(&key.as_str())) {
        drop(core.app_lock().imported().await);
    }
    // The names given to others have their own file, beside MDK's folder (W-7). Names that could not be written stay
    // the web view's until the next start.
    let names = entries
        .into_iter()
        .find(|entry| entry.key == nicknames::WEB_STORAGE_KEY);
    if let (Some(names), Some(folder)) = (names, core.runtime().host().app_data()) {
        let store = Nicknames::in_folder(folder);
        let kept =
            tokio::task::spawn_blocking(move || store.import(&names.value).map(|()| names.key));
        if let Ok(Ok(key)) = kept.await {
            taken.push(key);
        }
    }
    Ok(taken)
}
