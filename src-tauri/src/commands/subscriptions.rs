// SPDX-License-Identifier: AGPL-3.0-only
//! The active account's scope, and what all subscriptions have in common. Each area opens its own. See
//! docs/subscriptions.md.

use marmot_app::account_id_hex_from_ref;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::State;

use crate::{
    error::CommandError,
    ipc::{U64Text, redact},
    radio::{self, scope::RadioPortsState},
    runtime::AppRuntime,
    scope::{AccountScope, ScopeAccount, SessionState},
    subscriptions::{OpenError, SubscriptionRegistry},
};

/// The active account's scope. Subscriptions are opened in it.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountScopeInfo {
    pub scope_id: U64Text,
    pub account_id_hex: String,
}
redact!(AccountScopeInfo);

impl From<&AccountScope> for AccountScopeInfo {
    fn from(scope: &AccountScope) -> Self {
        Self {
            scope_id: scope.id().wire(),
            account_id_hex: scope.account().account_id_hex.clone(),
        }
    }
}

/// Makes an account on this device the active one, after everything the previous one had open is closed. The account
/// that is active already keeps its scope.
#[tauri::command]
#[specta::specta]
pub async fn activate_account_scope(
    account_ref: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    ports: State<'_, RadioPortsState>,
) -> Result<AccountScopeInfo, OpenError> {
    // Before anything is awaited, so that switches are ordered as they were asked for.
    let request = session.request();
    let lease = runtime.lease_for_user().await?;
    let accounts = lease.runtime.accounts().clone();
    let managed = tokio::task::spawn_blocking(move || accounts.managed_accounts())
        .await
        .map_err(|_| CommandError::Runtime {
            details: "reading the accounts stopped".to_owned(),
        })??;
    drop(lease);
    // One that is signed out can only be signed in again, and one that was unlinked not even that.
    let unlinked: Vec<String> = managed
        .iter()
        .filter(|account| account.unlinked)
        .map(|account| account.account_id_hex.clone())
        .collect();
    let signed_in = managed
        .into_iter()
        .filter(|account| !account.signed_out || account.unlinked);
    let account = find_account(
        signed_in.map(|account| ScopeAccount {
            account_ref: account.label,
            account_id_hex: account.account_id_hex,
        }),
        &account_ref,
    )?;
    if unlinked.contains(&account.account_id_hex) {
        return Err(CommandError::AccountUnlinked { account_ref }.into());
    }
    let scope = session.activate(request, account).await?;
    // A radio paired on this computer is opened again as its account becomes active, without waiting (docs/radio.md).
    if ports.0.is_some() {
        let runtime = (*runtime).clone();
        let ports = (*ports).clone();
        let opening = std::sync::Arc::downgrade(&scope);
        scope.own(tokio::spawn(async move {
            let (Some(scope), Ok(lease)) = (opening.upgrade(), runtime.lease()) else {
                return;
            };
            radio::scope::open_if_paired(&scope, &lease, &ports).await;
        }));
    }
    Ok(AccountScopeInfo::from(scope.as_ref()))
}

/// Leaves no account active, and closes everything the active one had open.
#[tauri::command]
#[specta::specta]
pub async fn deactivate_account_scope(session: State<'_, SessionState>) -> Result<(), OpenError> {
    session.deactivate().await;
    Ok(())
}

/// Closes a subscription. Nothing comes over its channel afterwards. One that is closed already is no error.
#[tauri::command]
#[specta::specta]
pub async fn close_subscription(
    sub_id: U64Text,
    registry: State<'_, SubscriptionRegistry>,
) -> Result<(), OpenError> {
    registry.close(sub_id.into()).await;
    Ok(())
}

/// Says that one `update` was handled, so that the next can come.
#[tauri::command]
#[specta::specta]
pub fn ack_subscription(sub_id: U64Text, registry: State<'_, SubscriptionRegistry>) {
    registry.acknowledge(sub_id.into());
}

area_commands!($ subscriptions [
    activate_account_scope,
    deactivate_account_scope,
    close_subscription,
    ack_subscription,
]);

/// The account with that label, hex id or `npub`.
fn find_account(
    mut accounts: impl Iterator<Item = ScopeAccount>,
    account_ref: &str,
) -> Result<ScopeAccount, CommandError> {
    let id = account_id_hex_from_ref(account_ref).ok();
    accounts
        .find(|account| {
            account.account_ref == account_ref || Some(&account.account_id_hex) == id.as_ref()
        })
        .ok_or_else(|| CommandError::UnknownAccount {
            account_ref: account_ref.to_owned(),
        })
}

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../scope/command_tests.rs"]
mod command_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_account_is_found_by_label_hex_and_npub() {
        let account = |name: &str| ScopeAccount {
            account_ref: name.to_owned(),
            account_id_hex: nostr::prelude::Keys::generate().public_key().to_hex(),
        };
        let alice = account("alice");
        let accounts = [account("bob"), alice.clone()];
        let npub = marmot_app::npub_for_account_id(&alice.account_id_hex).expect("npub");
        for text in ["alice", &alice.account_id_hex, &npub] {
            assert_eq!(
                find_account(accounts.iter().cloned(), text),
                Ok(alice.clone())
            );
        }
        assert_eq!(
            find_account(accounts.into_iter(), "carol"),
            Err(CommandError::UnknownAccount {
                account_ref: "carol".to_owned()
            })
        );
    }

    #[test]
    fn a_scope_is_in_camel_case_and_not_in_debug_output() {
        let info = AccountScopeInfo {
            scope_id: U64Text(7),
            account_id_hex: "PRIVATE".to_owned(),
        };
        assert_eq!(
            serde_json::to_value(&info).expect("serialise"),
            serde_json::json!({ "scopeId": "7", "accountIdHex": "PRIVATE" })
        );
        assert_eq!(format!("{info:?}"), "AccountScopeInfo { .. }");
    }
}
