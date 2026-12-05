// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Core/LinkPreview/LinkPreviewPreference.swift and
// whitenoise-ios/whitenoise-ios/Conversation/LinkPreviewSettingsStore.swift
//! "Show link previews", in `link-preview-preferences.json` beside MDK's folder. Off until the user turns it on, as in
//! White Noise: loading a preview tells the linked website the viewer's address and that they are reading the chat now.

use std::{
    fs, io,
    path::Path,
    sync::{Mutex, PoisonError},
};

use serde::{Deserialize, Serialize};
use specta::Type;

pub(crate) const FILE_NAME: &str = "link-preview-preferences.json";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct LinkPreviewSettings {
    pub enabled: bool,
}

/// One writer at a time.
static WRITER: Mutex<()> = Mutex::new(());

/// A file that is not there or cannot be read is the default: off.
pub(super) fn read(folder: &Path) -> LinkPreviewSettings {
    fs::read(folder.join(FILE_NAME))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

pub(super) fn write(folder: &Path, enabled: bool) -> io::Result<LinkPreviewSettings> {
    let _writer = WRITER.lock().unwrap_or_else(PoisonError::into_inner);
    let settings = LinkPreviewSettings { enabled };
    fs::create_dir_all(folder)?;
    let path = folder.join(FILE_NAME);
    // Written beside it and moved over it, so a crash leaves the old file or the new one.
    let partial = path.with_extension("json.partial");
    fs::write(
        &partial,
        serde_json::to_vec(&settings).map_err(io::Error::other)?,
    )?;
    fs::rename(&partial, &path)?;
    Ok(settings)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn previews_are_off_until_turned_on_and_the_choice_is_kept() {
        let folder = tempfile::tempdir().expect("folder");
        assert!(!read(folder.path()).enabled);
        assert!(write(folder.path(), true).expect("write").enabled);
        assert!(read(folder.path()).enabled);
        fs::write(folder.path().join(FILE_NAME), b"{not json").expect("write");
        assert!(!read(folder.path()).enabled);
    }
}
