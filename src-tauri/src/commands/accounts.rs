// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/account.rs (account lifecycle and keys)
//! Accounts: list, create, sign in and out, wipe, export keys. See docs/accounts.md.

use tauri::State;
use zeroize::Zeroizing;

use crate::{
    accounts::{
        self, AccountAttention, AccountList, AccountSetupReadiness, Accounts, CreatedIdentity,
        RemovedAccount, RestoredAccount, SecretText, SignedInAccount, SignedOutAccount,
        UserProfile,
    },
    error::CommandError,
    plugins::notify::LocalNotifications,
    push::AppPush,
    runtime::AppRuntime,
    scope::SessionState,
    subscriptions::{
        OpenError, OpenedSubscription, Opening, SubscriptionChannel, SubscriptionRegistry,
    },
};

/// The accounts on this device.
#[tauri::command]
#[specta::specta]
pub async fn list_accounts(
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    accounts: State<'_, Accounts>,
) -> Result<AccountList, OpenError> {
    accounts.list(&runtime, &session).await
}

/// Makes the account the app was left with the active one, or else the first that is signed in. Every page calls it
/// first.
#[tauri::command]
#[specta::specta]
pub async fn restore_account(
    preferred_account_id_hex: Option<String>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    accounts: State<'_, Accounts>,
) -> Result<RestoredAccount, OpenError> {
    accounts
        .restore(&runtime, &session, preferred_account_id_hex.as_deref())
        .await
}

/// Creates an identity with that profile, or with one MDK makes up, and makes it the active account.
#[tauri::command]
#[specta::specta]
pub async fn create_identity(
    profile: Option<UserProfile>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    accounts: State<'_, Accounts>,
) -> Result<CreatedIdentity, OpenError> {
    accounts.create(&runtime, &session, profile).await
}

/// How far an account's setup is. Reads local state only.
#[tauri::command]
#[specta::specta]
pub async fn account_setup_readiness(
    account_ref: String,
    runtime: State<'_, AppRuntime>,
) -> Result<AccountSetupReadiness, OpenError> {
    let lease = runtime.lease()?;
    Ok(accounts::setup_readiness(&lease, account_ref).await?)
}

/// Signs in with a private key (`nsec1…`) without the interactive setup. An account that was signed out here comes back
/// with its data.
#[tauri::command]
#[specta::specta]
pub async fn login(
    nsec: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    accounts: State<'_, Accounts>,
) -> Result<SignedInAccount, OpenError> {
    accounts
        .login(&runtime, &session, Zeroizing::new(nsec))
        .await
}

/// The same after `AccountSetupRecoveryRequired`, with the user's consent to what may stay on relays.
#[tauri::command]
#[specta::specta]
pub async fn login_recovering_incomplete_setup(
    nsec: String,
    acknowledge_possible_key_package_orphan: bool,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    accounts: State<'_, Accounts>,
) -> Result<SignedInAccount, OpenError> {
    accounts
        .login_recovering(
            &runtime,
            &session,
            Zeroizing::new(nsec),
            acknowledge_possible_key_package_orphan,
        )
        .await
}

/// Signs an account in that was signed out on this device, and makes it the active one.
#[tauri::command]
#[specta::specta]
pub async fn sign_in_account(
    account_ref: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    accounts: State<'_, Accounts>,
) -> Result<SignedInAccount, OpenError> {
    accounts.sign_in(&runtime, &session, &account_ref).await
}

/// Signs an account out, and keeps its data here.
#[tauri::command]
#[specta::specta]
pub async fn sign_out(
    account_ref: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    accounts: State<'_, Accounts>,
    push: State<'_, AppPush>,
    notifications: State<'_, LocalNotifications>,
) -> Result<SignedOutAccount, OpenError> {
    notifications.account_left(&account_ref);
    let exit = push.begin_exit(&account_ref).await;
    let left = accounts.sign_out(&runtime, &session, &account_ref).await;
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
    push: State<'_, AppPush>,
    notifications: State<'_, LocalNotifications>,
) -> Result<RemovedAccount, OpenError> {
    notifications.account_left(&account_ref);
    let exit = push.begin_exit(&account_ref).await;
    let left = accounts.remove(&runtime, &session, &account_ref).await;
    let stayed = left.as_ref().map_or(true, |left| !left.removed);
    exit.finish(stayed).await;
    left
}

/// The raw private key (`nsec1…`). Ask the user first: MDK logs it, and marks the key as handled insecurely for good.
#[tauri::command]
#[specta::specta]
pub async fn reveal_nsec(
    account_ref: String,
    runtime: State<'_, AppRuntime>,
) -> Result<SecretText, OpenError> {
    let lease = runtime.lease_for_user().await?;
    Ok(accounts::reveal_nsec(&lease, account_ref).await?)
}

/// The private key encrypted with a password (NIP-49, `ncryptsec1…`).
#[tauri::command]
#[specta::specta]
pub async fn export_encrypted_secret_key(
    account_ref: String,
    passphrase: String,
    runtime: State<'_, AppRuntime>,
) -> Result<SecretText, OpenError> {
    let passphrase = Zeroizing::new(passphrase);
    let lease = runtime.lease_for_user().await?;
    Ok(accounts::export_encrypted_secret_key(&lease, account_ref, passphrase).await?)
}

/// Follows the unread counts of every signed-in account. It belongs to no account, so it outlives a switch.
#[tauri::command]
#[specta::specta]
pub async fn open_account_attention(
    channel: SubscriptionChannel<AccountAttention>,
    runtime: State<'_, AppRuntime>,
    registry: State<'_, SubscriptionRegistry>,
    accounts: State<'_, Accounts>,
) -> Result<OpenedSubscription<AccountAttention>, OpenError> {
    let ticket = registry.ticket(registry.app_scope())?;
    let source = runtime
        .lease()?
        .runtime
        .subscribe_account_attention()
        .await
        .map_err(CommandError::from)?;
    let projection = accounts.attention();
    registry.open(
        ticket,
        Opening {
            snapshot: source.snapshot.clone(),
            source,
            commands: (),
            convert: move |snapshot| projection.project(snapshot),
            sink: channel,
        },
    )
}

area_commands!($ accounts [
    list_accounts,
    restore_account,
    create_identity,
    account_setup_readiness,
    login,
    login_recovering_incomplete_setup,
    sign_in_account,
    sign_out,
    remove_account,
    reveal_nsec,
    export_encrypted_secret_key,
    open_account_attention,
]);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../accounts/command_tests.rs"]
mod command_tests;
