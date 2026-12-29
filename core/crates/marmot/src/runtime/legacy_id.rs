// SPDX-License-Identifier: AGPL-3.0-only
// Translated from mdk/crates/marmot-account/src/secret_store.rs (KeychainSecretStore's move of legacy iOS entries)
//! The app's id before #1041, `chat.peoples.app`, which computers had until 0.1.4. Data folders and keychain services were
//! named after it; this takes them over under the id of every platform now, `dk.alexandra.peoples.chat`.

use std::{ffi::OsStr, fs, io, path::Path, sync::Arc};

use marmot_account::{
    AccountHomeError, AccountHomeResult, AccountSecretStore, AccountSummary, KeychainSecretStore,
};
use marmot_app::{AppError, MARMOT_ROOT_RUNTIME_LOCK_FILE, MarmotRootRuntimeLease};
use nostr::prelude::Keys;

use super::{deployment::APP_ID, storage_root};

/// What the desktop apps were called up to 0.1.4.
const LEGACY_ID: &str = "chat.peoples.app";

/// The name a folder or keychain service of ours had before: `dk.alexandra.peoples.chat.debug` was
/// `chat.peoples.app.debug`. `None` for a name that is not ours.
fn legacy_name(name: &str) -> Option<String> {
    let rest = name.strip_prefix(APP_ID)?;
    (rest.is_empty() || rest.starts_with('.')).then(|| format!("{LEGACY_ID}{rest}"))
}

/// What a start did with the data of the old id.
#[derive(Debug)]
pub(super) enum TakeOver {
    /// The folder is not named after the app's id: a test's.
    NotOurs,
    /// The old folder has no data.
    NothingThere,
    /// This folder has data already, which wins: the old folder is left as it is.
    HasData,
    /// An app of the old id has its data open. It is taken over at a later start.
    Busy,
    Moved,
    Failed(io::Error),
}

/// Moves MDK's folder from the old id's data folder beside `folder` into `folder`, when `folder` has no data yet: the
/// first start after the id changed. Once moved, the old folder has nothing left to move, so it happens once. Call it
/// before the runtime opens `folder`.
pub(super) fn take_over(folder: &Path) -> TakeOver {
    let Some(legacy) = folder
        .file_name()
        .and_then(OsStr::to_str)
        .and_then(legacy_name)
    else {
        return TakeOver::NotOurs;
    };
    let old_folder = folder.with_file_name(legacy);
    let old = old_folder.join(storage_root::MARMOT_DIRECTORY);
    let new = folder.join(storage_root::MARMOT_DIRECTORY);
    if !has_data(&old) {
        return TakeOver::NothingThere;
    }
    if has_data(&new) || fs::symlink_metadata(&new).is_ok_and(|found| !found.is_dir()) {
        return TakeOver::HasData;
    }
    // The lease is the old app's: it holds it while its runtime is open. Let go before the move, which Windows refuses
    // while a file in the folder is open.
    match MarmotRootRuntimeLease::try_acquire(&old) {
        Ok(lease) => drop(lease),
        Err(AppError::RuntimeBusy) => return TakeOver::Busy,
        Err(AppError::Io(error)) => return TakeOver::Failed(error),
        Err(other) => return TakeOver::Failed(io::Error::other(other.to_string())),
    }
    match moved(&old, &new, folder) {
        Ok(()) => {
            // Only when nothing else is in it.
            let _ = fs::remove_dir(&old_folder);
            TakeOver::Moved
        }
        Err(error) => TakeOver::Failed(error),
    }
}

/// The same, saying what happened on the terminal, which gets no account ids or keys.
pub(super) fn take_over_logged(folder: &Path) {
    match take_over(folder) {
        TakeOver::NotOurs | TakeOver::NothingThere | TakeOver::HasData => {}
        TakeOver::Busy => eprintln!("Data: {LEGACY_ID} is open in another app, not taken over"),
        TakeOver::Moved => eprintln!("Data: taken over from {LEGACY_ID}"),
        TakeOver::Failed(error) => eprintln!("Data: not taken over from {LEGACY_ID}: {error}"),
    }
}

fn moved(old: &Path, new: &Path, folder: &Path) -> io::Result<()> {
    storage_root::create_private(folder)?;
    // An earlier start may have left an empty one, or one with MDK's lock file alone.
    if fs::symlink_metadata(new).is_ok() {
        fs::remove_dir_all(new)?;
    }
    // Beside each other, so on one file system: the folder moves as a whole or not at all.
    fs::rename(old, new)
}

/// Whether MDK's folder has anything in it but its lock file, which a runtime makes before it opens anything.
fn has_data(root: &Path) -> bool {
    fs::read_dir(root).is_ok_and(|entries| {
        entries
            .flatten()
            .any(|entry| entry.file_name() != MARMOT_ROOT_RUNTIME_LOCK_FILE)
    })
}

/// The platform keychain under `service`, which reads the secrets of the old id's service too.
pub(super) fn keychain(service: &str) -> AccountHomeResult<Arc<dyn AccountSecretStore>> {
    let current: Arc<dyn AccountSecretStore> = Arc::new(KeychainSecretStore::new(service)?);
    Ok(match legacy_name(service) {
        Some(legacy) => Arc::new(Renamed {
            current,
            legacy: Arc::new(KeychainSecretStore::new(legacy)?),
        }),
        None => current,
    })
}

/// A keychain service that had another name. A secret only the old one has is copied into the new one when it is read,
/// checked, and then removed from the old one, as MDK moves the iOS entries of its old service. Writing and removing
/// clear the old one's copy too, so a removed account's key is not found there later.
pub(super) struct Renamed {
    pub(super) current: Arc<dyn AccountSecretStore>,
    pub(super) legacy: Arc<dyn AccountSecretStore>,
}

impl Renamed {
    fn move_from_legacy(&self, account: &AccountSummary) -> AccountHomeResult<Keys> {
        let keys = self.legacy.load_secret(account)?;
        self.current.write_secret(account, &keys)?;
        let copy = self.current.load_secret(account)?;
        if copy.secret_key() != keys.secret_key() {
            return Err(AccountHomeError::SecretStore(
                "the keychain entry moved from the old app id reads back differently".into(),
            ));
        }
        // Best effort: the old entry is only read when the new one is missing.
        let _ = self.legacy.remove_secret(account);
        Ok(keys)
    }
}

impl AccountSecretStore for Renamed {
    fn has_secret_for_label(&self, label: &str) -> AccountHomeResult<bool> {
        Ok(self.current.has_secret_for_label(label)? || self.legacy.has_secret_for_label(label)?)
    }

    fn has_secret_for_account_id(&self, account_id_hex: &str) -> AccountHomeResult<bool> {
        Ok(self.current.has_secret_for_account_id(account_id_hex)?
            || self.legacy.has_secret_for_account_id(account_id_hex)?)
    }

    fn write_secret(&self, account: &AccountSummary, keys: &Keys) -> AccountHomeResult<()> {
        self.current.write_secret(account, keys)?;
        let _ = self.legacy.remove_secret(account);
        Ok(())
    }

    fn load_secret(&self, account: &AccountSummary) -> AccountHomeResult<Keys> {
        match self.current.load_secret(account) {
            Err(AccountHomeError::SecretNotFound(_)) => self.move_from_legacy(account),
            other => other,
        }
    }

    fn remove_secret(&self, account: &AccountSummary) -> AccountHomeResult<()> {
        let current = self.current.remove_secret(account);
        let legacy = self.legacy.remove_secret(account);
        current.and(legacy)
    }
}

/// The folder of a build with this name, beside `folder`: for tests.
#[cfg(test)]
pub(super) fn legacy_folder(folder: &Path) -> std::path::PathBuf {
    let name = folder
        .file_name()
        .and_then(OsStr::to_str)
        .unwrap_or_default();
    folder.with_file_name(legacy_name(name).expect("one of our folders"))
}

#[cfg(test)]
#[path = "legacy_id_tests.rs"]
mod tests;
