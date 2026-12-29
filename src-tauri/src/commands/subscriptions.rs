// SPDX-License-Identifier: AGPL-3.0-only
//! The active account's scope, and what all subscriptions have in common. Each area opens its own. See
//! docs/subscriptions.md.

use crate::{
    error::CommandError,
    radio::{self, scope::RadioPortsState},
    runtime::AppRuntime,
    scope::{AccountScopeInfo, ScopeAccount, SessionState},
};
pub use pc_domain::api::subscriptions::*;
use tauri::State;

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

pc_domain::subscriptions_api!(table_commands $ [
    activate_account_scope,
    table deactivate_account_scope,
    table close_subscription,
    table ack_subscription,
]);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../scope/command_tests.rs"]
mod command_tests;
