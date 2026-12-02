// SPDX-License-Identifier: AGPL-3.0-only
// Translated from mdk/crates/marmot-uniffi/src/lib.rs and whitenoise-mac/whitenoise-mac/Core/MarmotClient.swift
//! Opens, starts and closes the real `marmot-app` runtime.

use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

use marmot_account::AccountHome;
use marmot_app::{MarmotApp, MarmotAppRuntime};

use super::{
    RuntimeConfig, RuntimeError, RuntimeErrorCode, RuntimeHost, SecretStorage,
    development_secrets::DevelopmentSecretStore, storage_root,
};

/// An open runtime and the app it runs over.
#[derive(Clone)]
pub struct OpenRuntime {
    pub app: MarmotApp,
    pub runtime: MarmotAppRuntime,
    /// The relays it was opened with.
    pub relays: Vec<String>,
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
        SecretStorage::Keychain => {
            AccountHome::open_with_keychain(&root, marmot.deployment.keychain_service.clone())?
        }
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
    Ok(OpenRuntime {
        app,
        runtime,
        relays: config.relays.clone(),
    })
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

    #[tokio::test]
    async fn no_data_directory_is_a_storage_root_error() {
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        let opened = MarmotHost::new(None, config).open().await.map(|_| ());
        assert_eq!(opened, Err(RuntimeErrorCode::StorageRootUnavailable.into()));
    }
}
