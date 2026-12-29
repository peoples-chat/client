// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/account.rs (account lifecycle and keys)
//! Accounts: list, create, sign in and out, wipe, export keys. See docs/accounts.md.

use pc_domain::Core;
pub use pc_domain::api::accounts::*;
use tauri::State;

use crate::{
    accounts::{self, AccountNext, Accounts, RemovedAccount, SignedOutAccount},
    link_previews::LinkPreviews,
    plugins::notify::LocalNotifications,
    runtime::AppRuntime,
    scope::SessionState,
};

/// Signs an account out, and keeps its data here.
#[tauri::command]
#[specta::specta]
pub async fn sign_out(
    account_ref: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    accounts: State<'_, Accounts>,
    core: State<'_, Core>,
    notifications: State<'_, LocalNotifications>,
) -> Result<SignedOutAccount, OpenError> {
    account_left(&runtime, &notifications, &account_ref).await;
    let exit = core.push().begin_exit(&account_ref).await;
    let left = Box::pin(accounts.sign_out(&runtime, &session, &account_ref)).await;
    exit.finish(left.is_err()).await;
    left
}

/// Removes an account and all its data from this device. Can take a minute.
#[tauri::command]
#[specta::specta]
pub async fn remove_account(
    account_ref: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    accounts: State<'_, Accounts>,
    core: State<'_, Core>,
    notifications: State<'_, LocalNotifications>,
) -> Result<RemovedAccount, OpenError> {
    account_left(&runtime, &notifications, &account_ref).await;
    let exit = core.push().begin_exit(&account_ref).await;
    let left = accounts.remove(&runtime, &session, &account_ref).await;
    let stayed = left.as_ref().map_or(true, |left| !left.removed);
    exit.finish(stayed).await;
    left
}

/// Removes an account and all its data from this device without the network: no group is left and no key package
/// deleted. For an unfinished sign-up, or an account whose groups its other devices keep.
#[tauri::command]
#[specta::specta]
pub async fn remove_account_locally(
    account_ref: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    accounts: State<'_, Accounts>,
    core: State<'_, Core>,
    notifications: State<'_, LocalNotifications>,
) -> Result<RemovedAccount, OpenError> {
    account_left(&runtime, &notifications, &account_ref).await;
    let exit = core.push().begin_exit(&account_ref).await;
    let left = accounts
        .remove_locally(&runtime, &session, &account_ref)
        .await;
    exit.finish(left.is_err()).await;
    left
}

/// Erases every account and everything else the app keeps in its storage folder, without the network, and leaves the
/// runtime running and empty. The answer is where the app goes: onboarding. Retry after a failure.
#[tauri::command]
#[specta::specta]
pub async fn erase_app_data(
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    accounts: State<'_, Accounts>,
    core: State<'_, Core>,
    notifications: State<'_, LocalNotifications>,
    previews: State<'_, LinkPreviews>,
) -> Result<AccountNext, OpenError> {
    let labels = match runtime.lease() {
        Ok(lease) => accounts::all(&lease).await.unwrap_or_default(),
        Err(_) => Vec::new(),
    };
    let mut exits = Vec::with_capacity(labels.len());
    for label in &labels {
        notifications.account_left(label);
        exits.push(core.push().begin_exit(label).await);
    }
    let erased = accounts.erase(&runtime, &session).await;
    for exit in exits {
        exit.finish(erased.is_err()).await;
    }
    // The pages it kept, and its choice of previews, which the files went with (LinkPreviewLoader.clearCache).
    previews.clear();
    erased
}

/// An account leaves: its waiting notifications go. They are kept by the account's own label, as MDK names it in a
/// notification, while the page may name the account by its hex id or `npub` (White Noise cancels with the account's
/// own ref). An account that cannot be found has none.
async fn account_left(runtime: &AppRuntime, notifications: &LocalNotifications, account_ref: &str) {
    let Ok(lease) = runtime.lease_for_user().await else {
        return notifications.account_left(account_ref);
    };
    match accounts::resolve(&lease, account_ref).await {
        Ok(account) => notifications.account_left(&account.label),
        Err(_) => notifications.account_left(account_ref),
    }
}

pc_domain::accounts_api!(table_commands $ [
    table list_accounts,
    table create_identity,
    table account_setup_readiness,
    table resume_account_setup,
    table login_recovering_incomplete_setup,
    sign_out,
    remove_account,
    remove_account_locally,
    erase_app_data,
    table reveal_nsec,
    table export_encrypted_secret_key,
    table open_account_attention,
]);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../accounts/command_tests.rs"]
mod command_tests;
