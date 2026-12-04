// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Core/MarmotClient.swift (MarmotStorageRoot),
// whitenoise-ios/Shared/AppContainerConfig.swift and whitenoise-ios/whitenoise-ios/Core/AppDataErasure.swift
// (eraseClosedRuntime)
//! Where MDK keeps its files.

use std::{
    fs, io,
    path::{Path, PathBuf},
};

use marmot_app::{AppError, MARMOT_ROOT_RUNTIME_LOCK_FILE, MarmotRootRuntimeLease};

use super::{RuntimeError, RuntimeErrorCode};

pub(crate) const MARMOT_DIRECTORY: &str = "Marmot";

/// Removes everything in a closed storage root but MDK's lock file: a runtime of another process may open that file at
/// any time, and its lock belongs to the file, not the name. The root is held meanwhile, so no runtime opens it while
/// its files go; one that has it open already makes this fail with `WouldBlock` and removes nothing. A root that is not
/// there has nothing to remove.
pub fn erase_closed(root: &Path) -> io::Result<()> {
    match fs::symlink_metadata(root) {
        Ok(metadata) if metadata.is_dir() => {}
        Ok(_) => return Err(io::ErrorKind::InvalidInput.into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    }
    let _held = MarmotRootRuntimeLease::try_acquire(root).map_err(|error| match error {
        AppError::RuntimeBusy => io::ErrorKind::WouldBlock.into(),
        AppError::Io(error) => error,
        other => io::Error::other(other.to_string()),
    })?;
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        if entry.file_name() == MARMOT_ROOT_RUNTIME_LOCK_FILE {
            continue;
        }
        // Not followed: a link goes, and what it points to stays.
        if entry.file_type()?.is_dir() {
            fs::remove_dir_all(entry.path())?;
        } else {
            fs::remove_file(entry.path())?;
        }
    }
    Ok(())
}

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
        let base = app_data.path().join("missing/dk.alexandra.peoples.chat");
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
    fn erasing_leaves_the_lock_file_only_and_keeps_what_links_point_to() {
        let app_data = tempfile::tempdir().expect("temporary directory");
        let root = resolve(app_data.path()).expect("create the root");
        drop(MarmotRootRuntimeLease::try_acquire(&root).expect("make the lock file"));
        fs::create_dir_all(root.join("accounts/alice")).expect("folder");
        fs::write(root.join("accounts/alice/account.json"), "{}").expect("file");
        fs::write(root.join("shared.sqlite3"), "x").expect("file");
        let outside = app_data.path().join("outside");
        fs::write(&outside, "kept").expect("file");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, root.join("link")).expect("link");

        erase_closed(&root).expect("erase");
        let left: Vec<_> = fs::read_dir(&root)
            .expect("read")
            .map(|entry| entry.expect("entry").file_name())
            .collect();
        assert_eq!(left, [MARMOT_ROOT_RUNTIME_LOCK_FILE]);
        assert_eq!(fs::read_to_string(outside).expect("read"), "kept");
        erase_closed(&app_data.path().join("missing")).expect("nothing to erase");
    }

    #[test]
    fn a_root_another_runtime_holds_is_not_erased() {
        let app_data = tempfile::tempdir().expect("temporary directory");
        let root = resolve(app_data.path()).expect("create the root");
        fs::write(root.join("shared.sqlite3"), "x").expect("file");
        let held = MarmotRootRuntimeLease::try_acquire(&root).expect("hold");
        let refused = erase_closed(&root).expect_err("busy");
        assert_eq!(refused.kind(), io::ErrorKind::WouldBlock);
        assert!(root.join("shared.sqlite3").exists());
        drop(held);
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
