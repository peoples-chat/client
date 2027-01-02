// SPDX-License-Identifier: AGPL-3.0-only
//! The device's settings that change what the app does (`session/settings.rs`).

pub use crate::session::settings::{
    DeviceSettings, DeviceSettingsChange, SettingsError, WebStorageEntry,
};
use crate::{
    Core,
    backup::{self, Backups},
    conversation::{
        hidden::{self, HiddenMessages},
        withheld::HiddenChange,
    },
    identity::sign_up,
    people::nicknames::{self, Nicknames},
    session::settings::{LOCK_KEYS, SettingsStore},
};

crate::api! { $ settings as settings_api;
    /// The device's settings, for every profile on it.
    fn device_settings(core) -> DeviceSettings;
    /// Changes the settings that are given, and answers them all.
    fn set_device_settings(core, change: DeviceSettingsChange) -> Result<DeviceSettings, SettingsError>;
    /// How many bits a second a voice note is recorded at: what the saved `sendQuality` asks for.
    fn voice_bits_per_second(core) -> u32;
    /// Takes over what the web view's storage holds of the core's (0.1.16 kept it there), and answers the keys the
    /// core has now. The page deletes those. A lock that was on there is on and locked when this answers. The names
    /// given to others (`nicknames`) and the messages deleted for oneself are among them.
    async fn import_web_storage(core, entries: Vec<WebStorageEntry>) -> Result<Vec<String>, SettingsError>;
}

fn store(core: &Core) -> SettingsStore {
    SettingsStore::in_folder(core.device_folder())
}

pub fn device_settings(core: &Core) -> DeviceSettings {
    store(core).read()
}

pub fn voice_bits_per_second(core: &Core) -> u32 {
    device_settings(core).send_quality.audio_bitrate_bps()
}

pub fn set_device_settings(
    core: &Core,
    change: DeviceSettingsChange,
) -> Result<DeviceSettings, SettingsError> {
    let changed = store(core).change(change)?;
    core.settings_changes().tell();
    Ok(changed)
}

pub async fn import_web_storage(
    core: &Core,
    entries: Vec<WebStorageEntry>,
) -> Result<Vec<String>, SettingsError> {
    let mut taken = store(core).import(&entries)?;
    core.settings_changes().tell();
    if taken.iter().any(|key| LOCK_KEYS.contains(&key.as_str())) {
        drop(core.app_lock().imported().await);
    }
    // A sign-up on its way (W-15): the core keeps its journal now.
    for entry in &entries {
        if entry.key == sign_up::journal::WEB_STORAGE_KEY && core.sign_up().import(&entry.value) {
            taken.push(entry.key.clone());
        }
    }
    let Some(folder) = core.runtime().host().app_data() else {
        return Ok(taken);
    };
    // The names given to others (W-7), the messages deleted for oneself (W-8) and what is known of each profile's
    // backup (W-14) have their own files, beside MDK's folder. What could not be written stays the web view's until the next start.
    for entry in entries {
        let kept = if entry.key == nicknames::WEB_STORAGE_KEY {
            let store = Nicknames::in_folder(folder);
            tokio::task::spawn_blocking(move || store.import(&entry.value).map(|()| Vec::new()))
        } else if entry.key == hidden::WEB_STORAGE_KEY {
            let store = HiddenMessages::in_folder(folder);
            tokio::task::spawn_blocking(move || store.import(&entry.value))
        } else if entry.key == backup::WEB_STORAGE_KEY {
            let store = Backups::in_folder(folder);
            tokio::task::spawn_blocking(move || store.import(&entry.value).map(|()| Vec::new()))
        } else {
            continue;
        };
        if let Ok(Ok(chats)) = kept.await {
            taken.push(entry.key);
            // A chat that is open already leaves out what was hidden in it.
            for (account_id_hex, group_id_hex) in chats {
                core.hidden_changes().tell(HiddenChange {
                    account_id_hex,
                    group_id_hex,
                });
            }
        }
    }
    Ok(taken)
}
