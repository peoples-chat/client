// SPDX-License-Identifier: AGPL-3.0-only
// Translated from mdk/crates/marmot-uniffi/src/lib.rs and whitenoise-mac/whitenoise-mac/Core/MarmotClient.swift
//! Opens, starts and closes the real `marmot-app` runtime.

use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

use marmot_account::{AccountHome, AccountHomeError};
use marmot_app::{MarmotApp, MarmotAppRuntime};

use super::{
    RuntimeConfig, RuntimeError, RuntimeErrorCode, RuntimeHost, SecretStorage,
    development_secrets::DevelopmentSecretStore, legacy_id, storage_root,
};

/// An open runtime and the app it runs over.
#[derive(Clone)]
pub struct OpenRuntime {
    pub app: MarmotApp,
    pub runtime: MarmotAppRuntime,
    /// The relays it was opened with.
    pub relays: Vec<String>,
    /// The relays a handover uses besides those (`RuntimeConfig::rendezvous_relays`).
    pub rendezvous_relays: Vec<String>,
    /// The accounts and their secret store, which MDK does not hand out.
    pub home: AccountHome,
}

impl OpenRuntime {
    /// A signed-out account that can only come back with its key, because the key is not on this device.
    pub fn key_is_missing(&self, label: &str) -> bool {
        key_is_missing(&self.home, label)
    }
}

pub struct MarmotHost {
    /// `None` when the platform names no data directory for the app.
    app_data: Option<PathBuf>,
    config: RuntimeConfig,
}

impl MarmotHost {
    pub fn new(app_data: Option<PathBuf>, config: RuntimeConfig) -> Self {
        Self { app_data, config }
    }

    /// The folder that holds MDK's folder.
    pub fn app_data(&self) -> Option<&Path> {
        self.app_data.as_deref()
    }

    /// The same folder and configuration with the transport cursor frozen, for a short runtime beside a suspended one: it
    /// must not move MDK's durable cursor past events it had no time to receive (a notification's action).
    pub fn frozen(&self) -> Self {
        Self {
            app_data: self.app_data.clone(),
            config: RuntimeConfig {
                cursor: marmot_app::CursorPersistence::Frozen,
                ..self.config.clone()
            },
        }
    }
}

impl RuntimeHost for MarmotHost {
    type Runtime = OpenRuntime;

    async fn open(&self) -> Result<OpenRuntime, RuntimeError> {
        let app_data = self
            .app_data
            .clone()
            .ok_or(RuntimeErrorCode::StorageRootUnavailable)?;
        let config = self.config.clone();
        // Opening reads the disk and the keychain. A blocking thread is still in the Tokio runtime, which MDK needs: it
        // spawns its relay tasks while it opens.
        tokio::task::spawn_blocking(move || open(&app_data, &config))
            .await
            .map_err(|_| RuntimeErrorCode::Runtime)?
    }

    async fn start(&self, open: &OpenRuntime) -> Result<(), RuntimeError> {
        Ok(open.runtime.start().await?)
    }

    async fn close(&self, open: OpenRuntime) {
        // An error means a database complained while it closed. All are closed and the root is free either way, so
        // there is nothing to retry.
        let _ = open.runtime.shutdown_and_close().await;
    }
}

fn open(app_data: &Path, config: &RuntimeConfig) -> Result<OpenRuntime, RuntimeError> {
    let root = storage_root::resolve(app_data)?;
    let marmot = config.marmot();
    let mut development = None;
    let account_home = match &config.secrets {
        SecretStorage::Keychain => AccountHome::open_with_secret_store(
            &root,
            legacy_id::keychain(&marmot.deployment.keychain_service)?,
        ),
        SecretStorage::Development(secrets) => {
            let service = marmot.deployment.keychain_service.clone();
            let store = Arc::new(DevelopmentSecretStore::open(
                &root,
                service,
                secrets.clone(),
            ));
            let home = AccountHome::open_with_secret_store(&root, store.clone());
            development = Some((store, home.clone()));
            home
        }
        SecretStorage::Custom(store) => AccountHome::open_with_secret_store(&root, store.clone()),
    };
    let home = account_home.clone();
    let app = MarmotApp::try_with_relays_and_account_home_and_config(
        &root,
        config.relays.clone(),
        account_home,
        marmot,
    )?;
    let runtime = app.runtime();
    // Now that the root is ours.
    if let Some((store, home)) = development {
        store.settle(&home);
    }
    sign_out_accounts_without_keys(&home);
    Ok(OpenRuntime {
        app,
        runtime,
        relays: config.relays.clone(),
        rendezvous_relays: config.rendezvous_relays.clone(),
        home,
    })
}

/// Signs out each signed-in account whose key is in no store here, and returns their labels. MDK would fail the whole
/// start for one of them, and the other accounts with it; signed out, it is not started, keeps its data, and comes back
/// when its key is entered again (`import_account_idempotent`). A store that cannot be read now (a locked keychain)
/// says nothing about the key: that account is left as it is, and the start fails or waits as before.
fn sign_out_accounts_without_keys(home: &AccountHome) -> Vec<String> {
    let mut signed_out = Vec::new();
    for account in home.accounts().unwrap_or_default() {
        if !account.local_signing || account.signed_out || account.unlinked {
            continue;
        }
        if key_is_missing(home, &account.label)
            && home.set_account_signed_out(&account.label, true).is_ok()
        {
            signed_out.push(account.label);
        }
    }
    if !signed_out.is_empty() {
        // No account id: the log is not the place for them.
        eprintln!(
            "Keys: {} account(s) signed out, their keys are not on this device",
            signed_out.len()
        );
    }
    signed_out
}

/// The account's own key is not here. Whatever else went wrong is not a missing key.
fn key_is_missing(home: &AccountHome, label: &str) -> bool {
    matches!(
        home.load_signing_keys(label),
        Err(AccountHomeError::SecretNotFound(_))
    )
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use marmot_app::MarmotRootRuntimeLease;

    use super::*;
    use crate::runtime::{
        AppRuntime, RetryPolicy, RuntimeOwner, RuntimePhase,
        testing::{self, MemorySecretStore},
    };

    fn host(app_data: &Path) -> MarmotHost {
        MarmotHost::new(
            Some(app_data.to_owned()),
            testing::config(Vec::new(), MemorySecretStore::default()),
        )
    }

    fn owner(app_data: &Path) -> AppRuntime {
        RuntimeOwner::new(host(app_data))
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_started_runtime_serves_local_reads() {
        let app_data = tempfile::tempdir().expect("temporary directory");
        let owner = owner(app_data.path());
        owner.start().await.expect("start");
        let lease = owner.lease().expect("lease");
        assert!(
            lease
                .app
                .account_unread_summary()
                .expect("read the accounts")
                .is_empty()
        );
        drop(lease);
        owner.shut_down().await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn suspending_closes_the_databases_and_frees_the_root_and_resuming_opens_it_again() {
        let app_data = tempfile::tempdir().expect("temporary directory");
        let root = app_data.path().join("Marmot");
        let owner = owner(app_data.path());
        owner.start().await.expect("start");
        let spent = owner.lease().expect("lease").clone();
        assert!(MarmotRootRuntimeLease::try_acquire(&root).is_err());

        owner.suspend().await;
        assert!(spent.runtime.storage_is_closed());
        drop(MarmotRootRuntimeLease::try_acquire(&root).expect("the root is free"));

        let state = owner.resume().await.expect("resume");
        assert_eq!((state.phase, state.generation), (RuntimePhase::Running, 2));
        assert!(!owner.lease().expect("lease").runtime.storage_is_closed());
        owner.shut_down().await;
        drop(MarmotRootRuntimeLease::try_acquire(&root).expect("the root is free"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_second_runtime_over_the_same_root_is_busy() {
        let app_data = tempfile::tempdir().expect("temporary directory");
        let host = host(app_data.path());
        let first = host.open().await.expect("open");
        let second = host.open().await.map(|_| ());
        assert_eq!(second, Err(RuntimeErrorCode::RuntimeBusy.into()));
        host.close(first).await;
        let again = host.open().await.expect("open after close");
        host.close(again).await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn starting_waits_for_another_owner_to_let_go() {
        let app_data = tempfile::tempdir().expect("temporary directory");
        let root = app_data.path().join("Marmot");
        let other = MarmotRootRuntimeLease::try_acquire(&root).expect("own the root");
        let owner = owner(app_data.path());
        let starting = tokio::spawn({
            let owner = owner.clone();
            async move { owner.start().await }
        });
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert_eq!(owner.state().phase, RuntimePhase::Starting);
        drop(other);
        let state = starting.await.expect("join").expect("start");
        assert_eq!(state.phase, RuntimePhase::Running);
        owner.shut_down().await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_root_that_stays_owned_is_reported_as_contention() {
        let app_data = tempfile::tempdir().expect("temporary directory");
        let root = app_data.path().join("Marmot");
        let _other = MarmotRootRuntimeLease::try_acquire(&root).expect("own the root");
        let retry = RetryPolicy::new(vec![Duration::from_millis(1); 2]);
        let owner = RuntimeOwner::with_retry_policy(host(app_data.path()), retry);
        assert_eq!(
            owner.start().await,
            Err(RuntimeErrorCode::RuntimeOwnershipContention.into())
        );
    }

    /// Two accounts made by an earlier build, whose secrets are in `store`.
    fn two_accounts(app_data: &Path, store: &MemorySecretStore) -> (String, String) {
        let root = storage_root::resolve(app_data).expect("root");
        let home = AccountHome::open_with_secret_store(&root, Arc::new(store.clone()));
        let alice = home.create_nostr_account().expect("create").label;
        let bob = home.create_nostr_account().expect("create").label;
        (alice, bob)
    }

    /// Removes the account's key from `store`, and returns it.
    fn forget_key(app_data: &Path, store: &MemorySecretStore, label: &str) -> nostr::prelude::Keys {
        use marmot_account::AccountSecretStore;
        let root = app_data.join(storage_root::MARMOT_DIRECTORY);
        let home = AccountHome::open_with_secret_store(&root, Arc::new(store.clone()));
        let keys = home.load_signing_keys(label).expect("key");
        let account = home.account(label).expect("account");
        store.remove_secret(&account).expect("remove");
        keys
    }

    fn running(lease: &OpenRuntime) -> Vec<(String, bool, bool)> {
        let mut accounts: Vec<_> = lease
            .runtime
            .accounts()
            .managed_accounts()
            .expect("accounts")
            .into_iter()
            .map(|account| (account.label, account.signed_out, account.running))
            .collect();
        accounts.sort();
        accounts
    }

    /// As a release build meets an account a debug build made: its key is in a file the release build does not read.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_start_with_an_account_whose_key_is_missing_succeeds_and_reports_that_account() {
        use marmot_account::AccountSecretStore;
        let app_data = tempfile::tempdir().expect("temporary directory");
        let store = MemorySecretStore::default();
        let (alice, bob) = two_accounts(app_data.path(), &store);
        let keys = forget_key(app_data.path(), &store, &alice);

        let owner = RuntimeOwner::new(MarmotHost::new(
            Some(app_data.path().to_owned()),
            testing::config(Vec::new(), store.clone()),
        ));
        let state = owner.start().await.expect("start");
        assert_eq!(state.phase, RuntimePhase::Running);
        let lease = owner.lease().expect("lease");
        let mut expected = vec![(alice.clone(), true, false), (bob.clone(), false, true)];
        expected.sort();
        assert_eq!(running(&lease), expected);
        assert!(lease.key_is_missing(&alice));
        assert!(!lease.key_is_missing(&bob));
        drop(lease);
        owner.shut_down().await;

        // Its data stayed: with its key back and signed in again, it starts with the others.
        let root = app_data.path().join(storage_root::MARMOT_DIRECTORY);
        let home = AccountHome::open_with_secret_store(&root, Arc::new(store.clone()));
        let account = home.account(&alice).expect("account");
        store.write_secret(&account, &keys).expect("write");
        home.set_account_signed_out(&alice, false).expect("sign in");
        let owner = RuntimeOwner::new(MarmotHost::new(
            Some(app_data.path().to_owned()),
            testing::config(Vec::new(), store),
        ));
        owner.start().await.expect("start again");
        let mut expected = vec![(alice, false, true), (bob, false, true)];
        expected.sort();
        assert_eq!(running(&owner.lease().expect("lease")), expected);
        owner.shut_down().await;
    }

    /// The issue's reproduction, in one folder: a debug build on a computer makes an account, with its key in a file, and a
    /// release build, which reads the keychain only, starts over the same data. Before the fix the start failed with
    /// `runtime` ("Startup failed / Please try again."); `evidence/968/` has both runs.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_release_start_over_a_debug_builds_account_starts_and_reports_it() {
        use crate::runtime::{DevelopmentSecrets, WriteTo};
        let app_data = tempfile::tempdir().expect("temporary directory");
        let keychain = MemorySecretStore::default();
        let debug_keychain = keychain.clone();
        let debug = DevelopmentSecrets {
            write_to: WriteTo::Files,
            open_keychain: Arc::new(move |_| Ok(Arc::new(debug_keychain.clone()))),
            log: Arc::new(|_| {}),
        };
        let mut config = testing::config(Vec::new(), MemorySecretStore::default());
        config.secrets = SecretStorage::Development(debug);
        let debug_build =
            RuntimeOwner::new(MarmotHost::new(Some(app_data.path().to_owned()), config));
        debug_build.start().await.expect("the debug build starts");
        let label = {
            let lease = debug_build.lease().expect("lease");
            lease.home.create_nostr_account().expect("create").label
        };
        debug_build.shut_down().await;
        let root = app_data.path().join(storage_root::MARMOT_DIRECTORY);
        assert!(
            root.join("development-secrets").is_dir(),
            "the key is in a file"
        );

        let release_build = RuntimeOwner::new(MarmotHost::new(
            Some(app_data.path().to_owned()),
            testing::config(Vec::new(), keychain),
        ));
        let started = release_build.start().await;
        eprintln!("release start: {started:?}");
        assert_eq!(started.map(|state| state.phase), Ok(RuntimePhase::Running));
        let lease = release_build.lease().expect("lease");
        assert_eq!(running(&lease), [(label.clone(), true, false)]);
        assert!(lease.key_is_missing(&label));
        eprintln!(
            "release start: account signed out, key missing: {}",
            lease.key_is_missing(&label)
        );
        drop(lease);
        release_build.shut_down().await;
    }

    /// A user's own sign-out keeps the key: such an account is not reported.
    #[tokio::test(flavor = "multi_thread")]
    async fn an_account_signed_out_with_its_key_is_not_reported() {
        let app_data = tempfile::tempdir().expect("temporary directory");
        let store = MemorySecretStore::default();
        let (alice, _) = two_accounts(app_data.path(), &store);
        let root = app_data.path().join(storage_root::MARMOT_DIRECTORY);
        AccountHome::open_with_secret_store(&root, Arc::new(store.clone()))
            .set_account_signed_out(&alice, true)
            .expect("sign out");
        let owner = RuntimeOwner::new(MarmotHost::new(
            Some(app_data.path().to_owned()),
            testing::config(Vec::new(), store),
        ));
        owner.start().await.expect("start");
        assert!(!owner.lease().expect("lease").key_is_missing(&alice));
        owner.shut_down().await;
    }

    /// A store that cannot be read at all: no account is signed out for it, and the start fails with a code that names
    /// the cause.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_locked_keychain_fails_the_whole_start_with_its_own_code() {
        use marmot_account::{AccountHomeResult, AccountSecretStore, AccountSummary};
        use nostr::prelude::Keys;

        struct Locked(MemorySecretStore);
        impl AccountSecretStore for Locked {
            fn has_secret_for_label(&self, label: &str) -> AccountHomeResult<bool> {
                self.0.has_secret_for_label(label)
            }
            fn has_secret_for_account_id(&self, id: &str) -> AccountHomeResult<bool> {
                self.0.has_secret_for_account_id(id)
            }
            fn write_secret(&self, account: &AccountSummary, keys: &Keys) -> AccountHomeResult<()> {
                self.0.write_secret(account, keys)
            }
            fn load_secret(&self, _account: &AccountSummary) -> AccountHomeResult<Keys> {
                Err(AccountHomeError::SecretStoreUnavailable("locked".into()))
            }
            fn remove_secret(&self, account: &AccountSummary) -> AccountHomeResult<()> {
                self.0.remove_secret(account)
            }
        }

        let app_data = tempfile::tempdir().expect("temporary directory");
        let store = MemorySecretStore::default();
        let (alice, _) = two_accounts(app_data.path(), &store);
        let mut config = testing::config(Vec::new(), store);
        config.secrets = SecretStorage::Custom(Arc::new(Locked(MemorySecretStore::default())));
        let host = MarmotHost::new(Some(app_data.path().to_owned()), config);
        let open = host.open().await.expect("open");
        assert!(
            !open.home.account(&alice).expect("account").signed_out,
            "a locked keychain signs nobody out"
        );
        assert_eq!(
            host.start(&open).await,
            Err(RuntimeErrorCode::KeystoreUnavailable.into())
        );
        host.close(open).await;
    }

    #[tokio::test]
    async fn no_data_directory_is_a_storage_root_error() {
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        let opened = MarmotHost::new(None, config).open().await.map(|_| ());
        assert_eq!(opened, Err(RuntimeErrorCode::StorageRootUnavailable.into()));
    }
}
