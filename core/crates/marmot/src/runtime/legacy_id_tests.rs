// SPDX-License-Identifier: AGPL-3.0-only
//! The take-over of the data and keys of the id before #1041.

use std::{fs, path::PathBuf};

use marmot_account::{AccountHomeError, AccountSecretStore, AccountSummary};
use marmot_app::{MARMOT_ROOT_RUNTIME_LOCK_FILE, MarmotRootRuntimeLease};
use nostr::prelude::Keys;

use super::*;
use crate::runtime::testing::MemorySecretStore;

const MARMOT: &str = storage_root::MARMOT_DIRECTORY;

/// A folder holding the data folders of apps, as `~/Library/Application Support` does.
struct Support {
    _dir: tempfile::TempDir,
    path: PathBuf,
}

impl Support {
    fn new() -> Self {
        let dir = tempfile::tempdir().expect("temporary directory");
        let path = dir.path().to_owned();
        Self { _dir: dir, path }
    }

    fn folder(&self, name: &str) -> PathBuf {
        self.path.join(name)
    }

    /// An account's file in MDK's folder of the data folder `name`.
    fn account(&self, name: &str, text: &str) {
        let accounts = self.folder(name).join(MARMOT).join("accounts/alice");
        fs::create_dir_all(&accounts).expect("folders");
        fs::write(accounts.join("account.json"), text).expect("file");
    }

    fn read(&self, name: &str) -> Option<String> {
        fs::read_to_string(
            self.folder(name)
                .join(MARMOT)
                .join("accounts/alice/account.json"),
        )
        .ok()
    }
}

#[test]
fn names_after_the_old_id_are_ours_and_others_are_not() {
    assert_eq!(legacy_name(APP_ID).as_deref(), Some("chat.peoples.app"));
    for suffix in [".debug", ".development"] {
        assert_eq!(
            legacy_name(&format!("{APP_ID}{suffix}")),
            Some(format!("chat.peoples.app{suffix}"))
        );
    }
    for other in ["", "e2e", "dk.alexandra.peoples.chatty", "chat.peoples.app"] {
        assert_eq!(legacy_name(other), None, "{other}");
    }
}

#[test]
fn the_first_start_takes_over_the_old_ids_data() {
    for name in [APP_ID.to_owned(), format!("{APP_ID}.debug")] {
        let support = Support::new();
        let folder = support.folder(&name);
        let old = legacy_folder(&folder);
        support.account(old.file_name().unwrap().to_str().unwrap(), "old");

        assert!(matches!(take_over(&folder), TakeOver::Moved), "{name}");
        assert_eq!(support.read(&name).as_deref(), Some("old"));
        // Once: the old folder had nothing else, and is gone with its data.
        assert!(!old.exists());
        assert!(matches!(take_over(&folder), TakeOver::NothingThere));
        assert_eq!(support.read(&name).as_deref(), Some("old"));
    }
}

#[cfg(unix)]
#[test]
fn the_folders_stay_private_and_what_else_the_old_folder_has_stays() {
    use std::os::unix::fs::PermissionsExt;
    let support = Support::new();
    support.account("chat.peoples.app", "old");
    fs::write(support.folder("chat.peoples.app").join("other"), "x").expect("file");
    let folder = support.folder(APP_ID);
    assert!(matches!(take_over(&folder), TakeOver::Moved));
    let mode = fs::metadata(&folder).expect("folder").permissions().mode();
    assert_eq!(mode & 0o777, 0o700);
    assert!(support.folder("chat.peoples.app/other").exists());
    assert!(!support.folder("chat.peoples.app").join(MARMOT).exists());
}

#[test]
fn nothing_is_touched_when_the_new_folder_has_data() {
    let support = Support::new();
    support.account("chat.peoples.app", "old");
    support.account(APP_ID, "new");
    assert!(matches!(
        take_over(&support.folder(APP_ID)),
        TakeOver::HasData
    ));
    assert_eq!(support.read("chat.peoples.app").as_deref(), Some("old"));
    assert_eq!(support.read(APP_ID).as_deref(), Some("new"));
}

#[test]
fn an_empty_new_folder_or_one_with_the_lock_alone_is_replaced() {
    let support = Support::new();
    support.account("chat.peoples.app", "old");
    let new = support.folder(APP_ID).join(MARMOT);
    fs::create_dir_all(&new).expect("folder");
    drop(MarmotRootRuntimeLease::try_acquire(&new).expect("make the lock file"));
    assert!(new.join(MARMOT_ROOT_RUNTIME_LOCK_FILE).exists());
    assert!(matches!(
        take_over(&support.folder(APP_ID)),
        TakeOver::Moved
    ));
    assert_eq!(support.read(APP_ID).as_deref(), Some("old"));
}

#[test]
fn an_old_folder_without_data_or_another_folder_is_left_alone() {
    let support = Support::new();
    fs::create_dir_all(support.folder("chat.peoples.app").join(MARMOT)).expect("empty");
    assert!(matches!(
        take_over(&support.folder(APP_ID)),
        TakeOver::NothingThere
    ));
    assert!(support.folder("chat.peoples.app").join(MARMOT).exists());
    assert!(!support.folder(APP_ID).exists());

    support.account("chat.peoples.app", "old");
    assert!(matches!(
        take_over(&support.folder("e2e")),
        TakeOver::NotOurs
    ));
    assert_eq!(support.read("chat.peoples.app").as_deref(), Some("old"));
}

#[test]
fn data_an_app_of_the_old_id_has_open_is_not_moved() {
    let support = Support::new();
    support.account("chat.peoples.app", "old");
    let held = MarmotRootRuntimeLease::try_acquire(support.folder("chat.peoples.app").join(MARMOT))
        .expect("hold");
    assert!(matches!(take_over(&support.folder(APP_ID)), TakeOver::Busy));
    assert_eq!(support.read("chat.peoples.app").as_deref(), Some("old"));
    drop(held);
    assert!(matches!(
        take_over(&support.folder(APP_ID)),
        TakeOver::Moved
    ));
}

fn account(keys: &Keys) -> AccountSummary {
    AccountSummary {
        label: "alice".to_owned(),
        account_id_hex: keys.public_key().to_hex(),
        local_signing: true,
        external_signing: false,
        signed_out: false,
        unlinked: false,
    }
}

fn renamed() -> (Renamed, MemorySecretStore, MemorySecretStore) {
    let (current, legacy) = (MemorySecretStore::default(), MemorySecretStore::default());
    let store = Renamed {
        current: Arc::new(current.clone()),
        legacy: Arc::new(legacy.clone()),
    };
    (store, current, legacy)
}

#[test]
fn a_key_only_the_old_service_has_is_read_and_moved_to_the_new_one() {
    let (store, current, legacy) = renamed();
    let keys = Keys::generate();
    let alice = account(&keys);
    legacy.write_secret(&alice, &keys).expect("write");
    assert!(
        store
            .has_secret_for_account_id(&alice.account_id_hex)
            .expect("has")
    );

    let read = store.load_secret(&alice).expect("load");
    assert_eq!(read.secret_key(), keys.secret_key());
    assert_eq!(
        current.load_secret(&alice).expect("moved").secret_key(),
        keys.secret_key()
    );
    assert!(matches!(
        legacy.load_secret(&alice),
        Err(AccountHomeError::SecretNotFound(_))
    ));
    assert_eq!(
        store.load_secret(&alice).expect("again").secret_key(),
        keys.secret_key()
    );
}

#[test]
fn the_new_service_wins_and_a_missing_key_is_missing_in_both() {
    let (store, current, legacy) = renamed();
    let (new, old) = (Keys::generate(), Keys::generate());
    let alice = account(&new);
    current.write_secret(&alice, &new).expect("write");
    legacy.write_secret(&alice, &old).expect("write");
    assert_eq!(
        store.load_secret(&alice).expect("load").secret_key(),
        new.secret_key()
    );

    let bob = account(&Keys::generate());
    assert!(
        !store
            .has_secret_for_account_id(&bob.account_id_hex)
            .expect("has")
    );
    assert!(matches!(
        store.load_secret(&bob),
        Err(AccountHomeError::SecretNotFound(_))
    ));
}

#[test]
fn writing_and_removing_clear_the_old_service_too() {
    let (store, current, legacy) = renamed();
    let keys = Keys::generate();
    let alice = account(&keys);
    legacy
        .write_secret(&alice, &Keys::generate())
        .expect("write");
    store.write_secret(&alice, &keys).expect("write");
    assert!(
        !legacy
            .has_secret_for_account_id(&alice.account_id_hex)
            .expect("has")
    );
    assert_eq!(
        current.load_secret(&alice).expect("load").secret_key(),
        keys.secret_key()
    );

    legacy.write_secret(&alice, &keys).expect("write");
    store.remove_secret(&alice).expect("remove");
    assert!(
        !store
            .has_secret_for_account_id(&alice.account_id_hex)
            .expect("has")
    );
}
