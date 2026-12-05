// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Core/PrivateKeyExport.swift (PrivateKeyExportKind: plain text, the key on one
// line and a newline) and whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/settings/KeyExportWrite.kt
// (writeKeyExport: the key goes into the document the user picked, false when that cannot take it)
//! The protected copy of the account key as a file. A computer asks where with its save panel; a phone hands the file to its
//! share sheet, which can save it to Files or another app. The page names neither a path nor a key: it gives the password and
//! the name the file is offered under, and the back end makes the copy, writes it, and deletes what it kept for the sheet.

use std::{
    fs,
    path::{Path, PathBuf},
};

use serde::Serialize;
use specta::Type;
use zeroize::Zeroizing;

use crate::desktop::save::{Staged, sanitized_file_name_if_usable};

/// The folder in the app's caches that holds a copy while the share sheet has it.
pub(crate) const SHARE_FOLDER: &str = "key-export";

/// The name a file of the protected copy is offered under when the page gives none that is usable.
pub(crate) const FALLBACK_NAME: &str = "account-key";

const EXTENSION: &str = "txt";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum KeyFileOutcome {
    /// Written where the user chose (a computer), under this name.
    Saved { file_name: String },
    /// The share sheet is gone (a phone). `completed`: the user chose where it went (iOS); Android cannot say.
    Shared { completed: bool },
    /// The user closed the panel. Nothing was written.
    Cancelled,
    /// Android: no app takes a file.
    NoTarget,
    /// It could not be written, or the sheet did not open. Nothing is left behind.
    Failed,
}

/// The name a file is offered under: the page's, without what could leave a folder or hide the file, ending in `.txt` (the
/// copy is plain text, which other Nostr apps read).
pub(crate) fn file_name(offered: &str) -> String {
    let name = sanitized_file_name_if_usable(offered).unwrap_or_else(|| FALLBACK_NAME.to_owned());
    let has_extension = Path::new(&name)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case(EXTENSION));
    if has_extension {
        name
    } else {
        format!("{name}.{EXTENSION}")
    }
}

/// What the file holds: the key on one line, and a newline, so it reads well in a terminal. Every importer trims it.
pub(crate) fn contents(key: &str) -> Zeroizing<Vec<u8>> {
    Zeroizing::new(format!("{}\n", key.trim()).into_bytes())
}

/// Only the owner may read the file, where the system has owners.
fn owner_only(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    #[cfg(not(unix))]
    let _ = path;
}

/// Writes the copy at the place the save panel chose, which already asked whether to replace a file there. It is staged in
/// that folder, so the name never holds half a key; a link at the name is refused, not followed.
pub(crate) fn write_chosen(path: &Path, key: &str) -> std::io::Result<PathBuf> {
    let folder = path.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    let mut staged = Staged::new(folder)?;
    staged.write(&contents(key))?;
    let saved = staged.replace(path)?;
    owner_only(&saved);
    Ok(saved)
}

/// Writes the copy for the share sheet into a folder of its own under `root`. Delete the folder with `forget` once the sheet
/// answered.
#[cfg_attr(desktop, allow(dead_code))] // The share sheet is a phone's.
pub(crate) fn write_for_sharing(root: &Path, name: &str, key: &str) -> std::io::Result<PathBuf> {
    let folder = root.join(SHARE_FOLDER).join(random_folder());
    let mut staged = Staged::new(&folder)?;
    staged.write(&contents(key))?;
    let written = staged.publish(name)?;
    owner_only(&written);
    Ok(written)
}

/// Deletes a copy written for the sheet, and its folder.
#[cfg_attr(desktop, allow(dead_code))]
pub(crate) fn forget(written: &Path) {
    let _ = fs::remove_file(written);
    if let Some(folder) = written.parent() {
        let _ = fs::remove_dir(folder);
    }
}

/// Deletes every copy left for a sheet: the app may have ended while the sheet had one.
pub(crate) fn forget_all(root: &Path) {
    let _ = fs::remove_dir_all(root.join(SHARE_FOLDER));
}

#[cfg_attr(desktop, allow(dead_code))]
fn random_folder() -> String {
    use std::hash::{BuildHasher, Hasher};
    let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
    hasher.write_u128(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |since| since.as_nanos()),
    );
    format!("{:016x}", hasher.finish())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_is_offered_under_a_safe_name_that_ends_in_txt() {
        assert_eq!(
            file_name("peoples.chat account key"),
            "peoples.chat account key.txt"
        );
        assert_eq!(file_name("key.TXT"), "key.TXT");
        assert_eq!(file_name("../../etc/passwd"), "passwd.txt");
        assert_eq!(file_name(".hidden"), "hidden.txt");
        assert_eq!(file_name(""), "account-key.txt");
        assert_eq!(file_name(" / "), "account-key.txt");
    }

    #[test]
    fn the_file_holds_the_key_on_one_line() {
        assert_eq!(contents(" ncryptsec1abc \n").as_slice(), b"ncryptsec1abc\n");
    }

    #[test]
    fn the_chosen_place_gets_the_key_and_only_the_owner_may_read_it() {
        let folder = tempfile::tempdir().expect("folder");
        let path = folder.path().join("key.txt");
        fs::write(&path, b"an older file the panel asked to replace").expect("file");
        let saved = write_chosen(&path, "ncryptsec1abc").expect("saved");
        assert_eq!(saved, path);
        assert_eq!(fs::read(&path).expect("read"), b"ncryptsec1abc\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&path).expect("meta").permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        let left: Vec<_> = fs::read_dir(folder.path()).expect("list").collect();
        assert_eq!(left.len(), 1, "no staging file is left");
    }

    #[cfg(unix)]
    #[test]
    fn a_link_at_the_chosen_name_is_not_followed() {
        let folder = tempfile::tempdir().expect("folder");
        let elsewhere = folder.path().join("elsewhere");
        fs::write(&elsewhere, b"not yours").expect("file");
        let link = folder.path().join("key.txt");
        std::os::unix::fs::symlink(&elsewhere, &link).expect("link");
        assert!(write_chosen(&link, "ncryptsec1abc").is_err());
        assert_eq!(fs::read(&elsewhere).expect("read"), b"not yours");
    }

    #[test]
    fn a_copy_for_the_sheet_has_a_folder_of_its_own_and_goes_with_it() {
        let root = tempfile::tempdir().expect("folder");
        let first = write_for_sharing(root.path(), "key.txt", "ncryptsec1abc").expect("first");
        let second = write_for_sharing(root.path(), "key.txt", "ncryptsec1abc").expect("second");
        assert_ne!(first.parent(), second.parent());
        assert_eq!(
            first.file_name().and_then(|name| name.to_str()),
            Some("key.txt"),
            "the sheet shows this name"
        );
        assert_eq!(fs::read(&first).expect("read"), b"ncryptsec1abc\n");
        forget(&first);
        assert!(!first.exists());
        assert!(!first.parent().expect("folder").exists());
        assert!(second.exists());
        forget_all(root.path());
        assert!(!root.path().join(SHARE_FOLDER).exists());
    }
}
