// SPDX-License-Identifier: AGPL-3.0-only
//! The device's settings that change what the app does (`session/settings.rs`).

pub use crate::session::settings::{
    DeviceSettings, DeviceSettingsChange, SettingsError, WebStorageEntry,
};
use crate::{
    Core,
    session::settings::{LOCK_KEYS, SettingsStore},
};

crate::api! { $ settings as settings_api;
    /// The device's settings, for every profile on it.
    fn device_settings(core) -> DeviceSettings;
    /// Changes the settings that are given, and answers them all.
    fn set_device_settings(core, change: DeviceSettingsChange) -> Result<DeviceSettings, SettingsError>;
    /// Takes over what the web view's storage holds of the core's (0.1.16 kept it there), and answers the keys the
    /// core has now. The page deletes those. A lock that was on there is on and locked when this answers.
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
    let taken = store(core).import(&entries)?;
    if taken.iter().any(|key| LOCK_KEYS.contains(&key.as_str())) {
        drop(core.app_lock().imported().await);
    }
    Ok(taken)
}
