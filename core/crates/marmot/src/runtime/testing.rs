// SPDX-License-Identifier: AGPL-3.0-only
//! For tests and the smoke open of a packaged app only: the app never uses this on the user's data.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use marmot_account::{AccountHomeError, AccountHomeResult, AccountSecretStore, AccountSummary};
use marmot_app::{CursorPersistence, MarmotDeployment};
use nostr::prelude::Keys;

use super::{RuntimeConfig, SecretStorage};

/// Account secrets in memory, keyed by account id as the platform keychain keys them. Clones share their secrets, so a
/// runtime can be closed and opened again over one store.
#[derive(Clone, Default)]
pub struct MemorySecretStore {
    secrets: Arc<Mutex<HashMap<String, Keys>>>,
}

impl MemorySecretStore {
    fn secrets(&self) -> MutexGuard<'_, HashMap<String, Keys>> {
        self.secrets.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A store of its own with the secrets this one has now: for a copy of a data folder, which then goes its own way.
    pub fn copy(&self) -> Self {
        Self {
            secrets: Arc::new(Mutex::new(self.secrets().clone())),
        }
    }
}

impl AccountSecretStore for MemorySecretStore {
    fn has_secret_for_label(&self, _label: &str) -> AccountHomeResult<bool> {
        Ok(false)
    }

    fn has_secret_for_account_id(&self, account_id_hex: &str) -> AccountHomeResult<bool> {
        Ok(self.secrets().contains_key(account_id_hex))
    }

    fn write_secret(&self, account: &AccountSummary, keys: &Keys) -> AccountHomeResult<()> {
        self.secrets()
            .insert(account.account_id_hex.clone(), keys.clone());
        Ok(())
    }

    fn load_secret(&self, account: &AccountSummary) -> AccountHomeResult<Keys> {
        self.secrets()
            .get(&account.account_id_hex)
            .cloned()
            .ok_or_else(|| AccountHomeError::SecretNotFound(account.account_id_hex.clone()))
    }

    fn remove_secret(&self, account: &AccountSummary) -> AccountHomeResult<()> {
        self.secrets().remove(&account.account_id_hex);
        Ok(())
    }
}

/// A runtime that contacts nothing but `relays`, which may be on this machine, and never the platform keychain.
pub fn config(relays: Vec<String>, secrets: MemorySecretStore) -> RuntimeConfig {
    #[cfg(any(test, feature = "test-support"))]
    storage_sqlite::relax_storage_for_test_process();
    RuntimeConfig {
        relays,
        rendezvous_relays: Vec::new(),
        deployment: MarmotDeployment::neutral(),
        secrets: SecretStorage::Custom(Arc::new(secrets)),
        cursor: CursorPersistence::Advance,
        allow_loopback_relays: true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account(keys: &Keys) -> AccountSummary {
        AccountSummary {
            label: "test".to_owned(),
            account_id_hex: keys.public_key().to_hex(),
            local_signing: true,
            external_signing: false,
            signed_out: false,
            unlinked: false,
        }
    }

    #[test]
    fn secrets_are_kept_until_removed_and_shared_by_clones() {
        let store = MemorySecretStore::default();
        let keys = Keys::generate();
        let account = account(&keys);
        assert!(matches!(
            store.load_secret(&account),
            Err(AccountHomeError::SecretNotFound(_))
        ));

        store.write_secret(&account, &keys).expect("write");
        let clone = store.clone();
        assert!(
            clone
                .has_secret_for_account_id(&account.account_id_hex)
                .expect("look up")
        );
        let loaded = clone.load_secret(&account).expect("load");
        assert_eq!(loaded.public_key(), keys.public_key());

        clone.remove_secret(&account).expect("remove");
        assert!(store.load_secret(&account).is_err());
        store.remove_secret(&account).expect("remove again");
    }
}
