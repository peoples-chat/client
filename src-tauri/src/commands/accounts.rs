// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/account.rs (account lifecycle and keys)
//! Accounts: list, create, sign in and out, wipe, export keys. See docs/accounts.md.

use tauri::State;
use zeroize::Zeroizing;

use crate::{
    accounts::{
        self, AccountAttention, AccountList, AccountNext, AccountSetupReadiness, Accounts,
        CreatedIdentity, RemovedAccount, SecretText, SignedInAccount, SignedOutAccount,
        UserProfile,
    },
    error::CommandError,
    link_previews::LinkPreviews,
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

/// Creates an identity with that profile, or with one MDK makes up, and makes it the active account.
#[tauri::command]
#[specta::specta]
pub async fn create_identity(
    profile: Option<UserProfile>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    accounts: State<'_, Accounts>,
) -> Result<CreatedIdentity, OpenError> {
    Box::pin(accounts.create(&runtime, &session, profile)).await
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

/// For a retry after a sign-up's setup did not finish: starts MDK again when the setup is `localReady` or
/// `publishing`, which resumes it. True when it did. Then wait with `account_setup_readiness`.
#[tauri::command]
#[specta::specta]
pub async fn resume_account_setup(
    account_ref: String,
    runtime: State<'_, AppRuntime>,
) -> Result<bool, OpenError> {
    let lease = runtime.lease_for_user().await?;
    Ok(Box::pin(accounts::resume_setup(&lease, account_ref)).await?)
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
    Box::pin(accounts.login_recovering(
        &runtime,
        &session,
        Zeroizing::new(nsec),
        acknowledge_possible_key_package_orphan,
    ))
    .await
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
    account_left(&runtime, &notifications, &account_ref).await;
    let exit = push.begin_exit(&account_ref).await;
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
    push: State<'_, AppPush>,
    notifications: State<'_, LocalNotifications>,
) -> Result<RemovedAccount, OpenError> {
    account_left(&runtime, &notifications, &account_ref).await;
    let exit = push.begin_exit(&account_ref).await;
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
    push: State<'_, AppPush>,
    notifications: State<'_, LocalNotifications>,
) -> Result<RemovedAccount, OpenError> {
    account_left(&runtime, &notifications, &account_ref).await;
    let exit = push.begin_exit(&account_ref).await;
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
    push: State<'_, AppPush>,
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
        exits.push(push.begin_exit(label).await);
    }
    let erased = accounts.erase(&runtime, &session).await;
    for exit in exits {
        exit.finish(erased.is_err()).await;
    }
    // The pages it kept, and its choice of previews, which the files went with (LinkPreviewLoader.clearCache).
    previews.clear();
    erased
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
    create_identity,
    account_setup_readiness,
    resume_account_setup,
    login_recovering_incomplete_setup,
    sign_out,
    remove_account,
    remove_account_locally,
    erase_app_data,
    reveal_nsec,
    export_encrypted_secret_key,
    open_account_attention,
]);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../accounts/command_tests.rs"]
mod command_tests;
