// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Core/AccountRoster.swift and WorkspaceState+Account.swift
// (accountItem)
//! The one owner of the account list. MDK holds the accounts and sends no event when they change; this reads them in
//! order, so that an old read never replaces a newer one.

use tokio::sync::{Mutex, MutexGuard};

use super::{AccountItem, AccountList, blocking};
use crate::{error::CommandError, ipc::U64Text, runtime::OpenRuntime};

/// What MDK did, for when the list cannot be read afterwards.
pub enum Change {
    SignedOut(String),
    Removed(String),
}

impl Change {
    fn apply(&self, accounts: &mut Vec<AccountItem>) {
        match self {
            Self::SignedOut(id) => {
                for account in accounts {
                    if account.account_id_hex == *id {
                        account.signed_out = true;
                        account.running = false;
                    }
                }
            }
            Self::Removed(id) => accounts.retain(|account| account.account_id_hex != *id),
        }
    }
}

#[derive(Default)]
struct Installed {
    revision: u64,
    accounts: Vec<AccountItem>,
}

impl Installed {
    fn install(&mut self, accounts: Vec<AccountItem>) -> AccountList {
        self.revision += 1;
        self.accounts = accounts;
        AccountList {
            revision: U64Text(self.revision),
            accounts: self.accounts.clone(),
        }
    }
}

#[derive(Default)]
pub struct AccountRoster {
    /// Held while MDK is read, and given in the order it is asked for.
    installed: Mutex<Installed>,
    changing: Mutex<()>,
}

impl AccountRoster {
    /// One change of accounts at a time. Another one waits.
    pub async fn change(&self) -> MutexGuard<'_, ()> {
        self.changing.lock().await
    }

    /// The same without waiting. None when a change runs.
    pub fn change_if_none_runs(&self) -> Option<MutexGuard<'_, ()>> {
        self.changing.try_lock().ok()
    }

    /// The ids of the accounts as they were last listed. None before the first list.
    pub async fn listed_ids(&self) -> Vec<String> {
        let installed = self.installed.lock().await;
        let ids = installed.accounts.iter();
        ids.map(|account| account.account_id_hex.clone()).collect()
    }

    /// Reads and installs the list. A failed read installs nothing.
    pub async fn reload(&self, open: &OpenRuntime) -> Result<AccountList, CommandError> {
        let mut installed = self.installed.lock().await;
        Ok(installed.install(read(open).await?))
    }

    /// The same after MDK made `change`, which stands even when the list cannot be read. An account that was removed is
    /// gone whatever the read says.
    pub async fn settle(&self, open: &OpenRuntime, change: Change) -> AccountList {
        let mut installed = self.installed.lock().await;
        let read = read(open).await;
        installed.settle(read, &change)
    }
}

impl Installed {
    fn settle(
        &mut self,
        read: Result<Vec<AccountItem>, CommandError>,
        change: &Change,
    ) -> AccountList {
        let accounts = match (read, change) {
            (Ok(accounts), Change::SignedOut(_)) => accounts,
            (Ok(mut accounts), Change::Removed(_)) => {
                change.apply(&mut accounts);
                accounts
            }
            (Err(_), _) => {
                let mut accounts = self.accounts.clone();
                change.apply(&mut accounts);
                accounts
            }
        };
        self.install(accounts)
    }
}

/// MDK's list with names and pictures, without installing it.
pub async fn read(open: &OpenRuntime) -> Result<Vec<AccountItem>, CommandError> {
    let open = open.clone();
    blocking(move || {
        let accounts = open.runtime.accounts().managed_accounts()?;
        Ok(accounts
            .into_iter()
            .map(|account| {
                let id = account.account_id_hex;
                // A profile that cannot be read leaves the account in the list.
                let profile = open
                    .app
                    .directory()
                    .directory_entry_for_account_id(&id)
                    .ok()
                    .flatten()
                    .and_then(|entry| entry.profile);
                let (display_name, name, picture_url) =
                    profile.map_or((None, None, None), |p| (p.display_name, p.name, p.picture));
                // Only a signed-out account is looked up: a signed-in one has its key, or the start signed it out.
                let key_missing = account.signed_out
                    && account.local_signing
                    && !account.unlinked
                    && open.key_is_missing(&account.label);
                AccountItem {
                    npub: marmot_app::npub_for_account_id(&id).ok(),
                    display_name: shown_name(
                        [
                            display_name,
                            name,
                            open.runtime.display_name_for_account_id(&id),
                            Some(account.label.clone()),
                        ],
                        &id,
                    ),
                    picture_url,
                    label: account.label,
                    account_id_hex: id,
                    local_signing: account.local_signing,
                    external_signing: account.external_signing,
                    signed_out: account.signed_out,
                    running: account.running,
                    unlinked: account.unlinked,
                    key_missing,
                }
            })
            .collect())
    })
    .await
}

/// The first that says something. A generated account's label is its key, which is no name.
fn shown_name(names: [Option<String>; 4], account_id_hex: &str) -> Option<String> {
    names
        .into_iter()
        .flatten()
        .map(|name| name.trim().to_owned())
        .find(|name| !name.is_empty() && name != account_id_hex)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account(id: &str) -> AccountItem {
        AccountItem {
            label: id.to_owned(),
            account_id_hex: id.to_owned(),
            npub: None,
            display_name: None,
            picture_url: None,
            local_signing: true,
            external_signing: false,
            signed_out: false,
            running: true,
            unlinked: false,
            key_missing: false,
        }
    }

    fn names(list: &AccountList) -> Vec<(&str, bool, bool)> {
        list.accounts
            .iter()
            .map(|account| (account.label.as_str(), account.signed_out, account.running))
            .collect()
    }

    fn failed() -> Result<Vec<AccountItem>, CommandError> {
        Err(CommandError::RuntimeBusy)
    }

    #[test]
    fn a_sign_out_stands_when_the_list_cannot_be_read() {
        let mut installed = Installed::default();
        installed.install(vec![account("a"), account("b")]);
        let list = installed.settle(failed(), &Change::SignedOut("a".to_owned()));
        assert_eq!(names(&list), [("a", true, false), ("b", false, true)]);
        assert_eq!(list.revision, U64Text(2));
    }

    #[test]
    fn a_removal_stands_whatever_the_read_says() {
        let removed = Change::Removed("a".to_owned());
        let mut installed = Installed::default();
        installed.install(vec![account("a"), account("b")]);
        let lagging = installed.settle(Ok(vec![account("a"), account("b")]), &removed);
        assert_eq!(names(&lagging), [("b", false, true)]);

        installed.install(vec![account("a")]);
        assert!(installed.settle(failed(), &removed).accounts.is_empty());
    }

    #[test]
    fn a_name_is_the_profiles_before_the_label_and_never_the_key() {
        let some = |text: &str| Some(text.to_owned());
        let id = "ab".repeat(32);
        for (names, expected) in [
            (
                [some(" Ann "), some("ann"), None, some("label")],
                some("Ann"),
            ),
            ([some("  "), some("ann"), None, some("label")], some("ann")),
            ([None, None, some("seen"), some("label")], some("seen")),
            ([None, None, None, some("label")], some("label")),
            ([None, None, some(&id), some(&id)], None),
        ] {
            assert_eq!(shown_name(names, &id), expected);
        }
    }
}
