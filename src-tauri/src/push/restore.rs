// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/NativePushRestoreIntents.swift
//! Accounts whose push a sign-out turned off and must turn on again if the sign-out does not finish. Written before push
//! is turned off, so that a process that dies in between leaves it for the next start.

use std::{
    collections::BTreeSet,
    fs,
    path::PathBuf,
    sync::{Mutex, MutexGuard, PoisonError},
};

/// In the app's own data directory. MDK's folder is beside it, but on iOS in the App Group's container when there is one.
pub(super) const FILE: &str = "push-restore.json";

pub(super) struct RestoreIntents {
    /// None keeps them in memory only, when the platform names no data directory.
    file: Option<PathBuf>,
    accounts: Mutex<BTreeSet<String>>,
}

impl RestoreIntents {
    pub(super) fn open(file: Option<PathBuf>) -> Self {
        let accounts = file
            .as_ref()
            .and_then(|file| fs::read(file).ok())
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Self {
            file,
            accounts: Mutex::new(accounts),
        }
    }

    pub(super) fn accounts(&self) -> Vec<String> {
        self.lock().iter().cloned().collect()
    }

    pub(super) fn contains(&self, account: &str) -> bool {
        self.lock().contains(account)
    }

    pub(super) fn mark(&self, account: &str) {
        let mut accounts = self.lock();
        accounts.insert(account.to_owned());
        self.save(&accounts);
    }

    pub(super) fn clear(&self, account: &str) {
        let mut accounts = self.lock();
        if accounts.remove(account) {
            self.save(&accounts);
        }
    }

    fn lock(&self) -> MutexGuard<'_, BTreeSet<String>> {
        self.accounts.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Best effort, as a preference is: a full disk must not stop a sign-out.
    fn save(&self, accounts: &BTreeSet<String>) {
        let Some(file) = &self.file else { return };
        let _ = if accounts.is_empty() {
            fs::remove_file(file)
        } else {
            let next = file.with_extension("new");
            serde_json::to_vec(accounts)
                .map_err(std::io::Error::other)
                .and_then(|bytes| fs::write(&next, bytes))
                .and_then(|()| fs::rename(&next, file))
        };
    }
}

/// What a listed or unlisted account is. MDK's list skips records it cannot read, so absence alone proves nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Presence {
    SignedIn,
    SignedOut,
    Removed,
    Unknown,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn intents_outlive_the_process_until_they_are_cleared() {
        let dir = tempfile::tempdir().expect("temporary directory");
        let file = dir.path().join(FILE);
        let intents = RestoreIntents::open(Some(file.clone()));
        intents.mark("b");
        intents.mark("a");
        let reopened = RestoreIntents::open(Some(file.clone()));
        assert_eq!(reopened.accounts(), ["a", "b"]);
        reopened.clear("a");
        reopened.clear("never marked");
        reopened.clear("b");
        assert!(!file.exists());
        assert!(RestoreIntents::open(Some(file)).accounts().is_empty());
    }

    #[test]
    fn a_damaged_file_is_as_good_as_none() {
        let dir = tempfile::tempdir().expect("temporary directory");
        let file = dir.path().join(FILE);
        fs::write(&file, "not JSON").expect("write");
        assert!(RestoreIntents::open(Some(file)).accounts().is_empty());
    }
}
