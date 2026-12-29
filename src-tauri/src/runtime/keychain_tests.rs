// SPDX-License-Identifier: AGPL-3.0-only
//! A development build's secrets in files, under the whole back end. The files and the move out of the keychain are
//! tested in the crate pc-marmot (`runtime/development_secrets_tests.rs`); this is the one test that needs the app's
//! accounts. Nothing here opens the platform keychain.

use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

use marmot_account::{AccountHome, AccountHomeResult, AccountSecretStore, AccountSummary};
use nostr::prelude::Keys;

use crate::{
    accounts::{Accounts, testing::TURN},
    runtime::{
        AppRuntime, DEVELOPMENT_SECRETS_DIRECTORY, DevelopmentSecrets, MarmotHost, OpenRuntime,
        RuntimeConfig, RuntimeLease, RuntimeOwner, SecretStorage, WriteTo,
        testing::{self, MemorySecretStore},
    },
    scope::SessionState,
    subscriptions::SubscriptionRegistry,
};

/// A keychain that counts its calls, opening it included.
#[derive(Clone, Default)]
struct Keychain {
    secrets: MemorySecretStore,
    calls: Arc<AtomicUsize>,
}

impl Keychain {
    fn call(&self) {
        self.calls.fetch_add(1, Ordering::SeqCst);
    }

    fn holds(&self, id: &str) -> bool {
        self.secrets.has_secret_for_account_id(id).expect("look up")
    }

    fn take_calls(&self) -> usize {
        self.calls.swap(0, Ordering::SeqCst)
    }

    /// What a development build is told: write to files, and this keychain to move the secrets out of.
    fn secrets(&self) -> DevelopmentSecrets {
        let keychain = self.clone();
        DevelopmentSecrets {
            write_to: WriteTo::Files,
            open_keychain: Arc::new(move |service| {
                assert_eq!(service, "the service");
                keychain.call();
                Ok(Arc::new(keychain.clone()))
            }),
            log: Arc::new(|_| {}),
        }
    }
}

impl AccountSecretStore for Keychain {
    fn has_secret_for_label(&self, _label: &str) -> AccountHomeResult<bool> {
        Ok(false)
    }

    fn has_secret_for_account_id(&self, id: &str) -> AccountHomeResult<bool> {
        self.call();
        self.secrets.has_secret_for_account_id(id)
    }

    fn write_secret(&self, account: &AccountSummary, keys: &Keys) -> AccountHomeResult<()> {
        self.call();
        self.secrets.write_secret(account, keys)
    }

    fn load_secret(&self, account: &AccountSummary) -> AccountHomeResult<Keys> {
        self.call();
        self.secrets.load_secret(account)
    }

    fn remove_secret(&self, account: &AccountSummary) -> AccountHomeResult<()> {
        self.call();
        self.secrets.remove_secret(account)
    }
}

/// The whole app back end: start, account creation, sign-out and removal.
#[tokio::test(flavor = "multi_thread")]
async fn a_start_and_the_life_of_an_account_make_no_keychain_call() {
    let _turn = TURN.lock().await;
    let app_data = tempfile::tempdir().expect("temporary directory");
    let keychain = Keychain::default();
    let earlier = AccountHome::open_with_secret_store(
        app_data.path().join("Marmot"),
        Arc::new(keychain.clone()),
    );
    let moved = earlier.create_account("alice").expect("create");
    keychain.take_calls();

    let start = async || -> AppRuntime {
        let mut config: RuntimeConfig = testing::config(
            vec!["ws://127.0.0.1:9".to_owned()],
            MemorySecretStore::default(),
        );
        config.deployment.keychain_service = "the service".to_owned();
        config.secrets = SecretStorage::Development(keychain.secrets());
        let owner = RuntimeOwner::new(MarmotHost::new(Some(app_data.path().to_owned()), config));
        owner.start().await.expect("start");
        owner
    };
    let runtime = start().await;
    assert!(keychain.take_calls() > 0);
    assert!(!keychain.holds(&moved.account_id_hex));
    runtime.shut_down().await;

    let runtime = start().await;
    let session = SessionState::new(SubscriptionRegistry::new(runtime.subscribe()));
    let accounts = Accounts::new(Arc::new(|_| {}));
    let created = accounts
        .create(&runtime, &session, None)
        .await
        .expect("create")
        .account
        .account_id_hex;
    let file = |id: &str| {
        let secrets = app_data
            .path()
            .join("Marmot")
            .join(DEVELOPMENT_SECRETS_DIRECTORY);
        secrets.join("accounts").join(id).join("secret.json")
    };
    assert!(file(&created).exists());
    accounts
        .sign_out(&runtime, &session, &created)
        .await
        .expect("sign out");
    assert!(file(&created).exists(), "a sign-out keeps the key");
    runtime.shut_down().await;

    let runtime = start().await;
    for id in [&created, &moved.account_id_hex] {
        let gone = accounts
            .remove(&runtime, &session, id)
            .await
            .expect("remove");
        assert!(gone.removed);
        assert!(!file(id).exists());
    }
    let lease: RuntimeLease<OpenRuntime> = runtime.lease().expect("lease");
    assert!(
        lease
            .app
            .account_unread_summary()
            .expect("read the accounts")
            .is_empty()
    );
    drop(lease);
    runtime.shut_down().await;
    assert_eq!(keychain.take_calls(), 0);
}
