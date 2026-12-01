// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Core/MarmotClient.swift (MarmotStorageRoot) and
// whitenoise-ios/Shared/AppContainerConfig.swift
//! Where MDK keeps its files.

use std::{
    fs,
    path::{Path, PathBuf},
};

use super::{RuntimeError, RuntimeErrorCode};

const MARMOT_DIRECTORY: &str = "Marmot";

/// The storage root under the app's data directory, created when missing and kept out of backups. There is no second
/// place to fall back to: it would split the account's data.
pub(super) fn resolve(app_data: &Path) -> Result<PathBuf, RuntimeError> {
    let root = app_data.join(MARMOT_DIRECTORY);
    create_private(&root)
        .map_err(|_| RuntimeError::new(RuntimeErrorCode::StorageRootUnavailable))?;
    exclude_from_backup(&root);
    Ok(root)
}

/// Does nothing to a directory that exists; fails when the path is something else.
pub(super) fn create_private(root: &Path) -> std::io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(root)
}

/// MDK's databases and media use keys bound to this device, so a restored copy is unreadable, and MDK asks hosts to keep
/// them out of backups. Best effort: a failure must not stop the app from opening. Android does it in its manifest.
#[cfg(target_vendor = "apple")]
fn exclude_from_backup(root: &Path) {
    use objc2_foundation::{NSNumber, NSString, NSURL, NSURLIsExcludedFromBackupKey};

    let Some(path) = root.to_str() else { return };
    let url = NSURL::fileURLWithPath(&NSString::from_str(path));
    // SAFETY: the key is a constant of Foundation, and its value is a boolean number, as Foundation documents.
    let _ = unsafe {
        url.setResourceValue_forKey_error(
            Some(&NSNumber::new_bool(true)),
            NSURLIsExcludedFromBackupKey,
        )
    };
}

#[cfg(not(target_vendor = "apple"))]
fn exclude_from_backup(_root: &Path) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_root_is_created_once_and_kept() {
        let app_data = tempfile::tempdir().expect("temporary directory");
        let base = app_data.path().join("missing/chat.peoples.app");
        let root = resolve(&base).expect("create the root");
        assert_eq!(root, base.join("Marmot"));
        fs::write(root.join("kept"), "x").expect("write a file");
        assert_eq!(resolve(&base).expect("find the root"), root);
        assert!(root.join("kept").exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_new_root_is_readable_by_its_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let app_data = tempfile::tempdir().expect("temporary directory");
        let root = resolve(app_data.path()).expect("create the root");
        let mode = fs::metadata(root).expect("metadata").permissions().mode();
        assert_eq!(mode & 0o777, 0o700);
    }

    #[test]
    fn a_root_that_is_not_a_directory_is_refused() {
        let app_data = tempfile::tempdir().expect("temporary directory");
        fs::write(app_data.path().join("Marmot"), "x").expect("write a file");
        assert_eq!(
            resolve(app_data.path()),
            Err(RuntimeErrorCode::StorageRootUnavailable.into())
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_root_is_kept_out_of_backups() {
        use objc2_foundation::{NSNumber, NSString, NSURL, NSURLIsExcludedFromBackupKey};
        let app_data = tempfile::tempdir().expect("temporary directory");
        let root = resolve(app_data.path()).expect("create the root");
        let url = NSURL::fileURLWithPath(&NSString::from_str(root.to_str().expect("utf-8")));
        let mut value = None;
        // SAFETY: the key is a constant of Foundation, and the value is read as the type it documents.
        unsafe {
            url.getResourceValue_forKey_error(&mut value, NSURLIsExcludedFromBackupKey)
                .expect("read the backup flag");
        }
        let value = value.expect("a value");
        assert!(
            value
                .downcast_ref::<NSNumber>()
                .expect("a number")
                .as_bool()
        );
    }
}
