// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/nip46.rs (Nip46SessionFfi and the nip46_* calls of
// Marmot), as whitenoise-android's state/AppStateRemoteSigners.kt, AppStateExternalSigners.kt and
// ui/onboarding/remotesigner/RemoteSignerPairing.kt call them
//! Remote signers (NIP-46). A pairing is started, its grants approved, and its signer connected; then it signs in, or
//! pairs an existing account again. An account's session is read back, reconnected, reviewed and ended by account. What
//! fails is `Nip46` with MDK's reason. See docs/remote-signer.md.

use tauri::State;

use crate::{
    accounts::{Accounts, SecretText, SignedInAccount},
    nip46::{
        self, Nip46Permissions, Nip46Status, RemoteSignerAccountStatus, RemoteSignerMethod,
        RemoteSignerPairing, RemoteSigners,
    },
    runtime::AppRuntime,
    scope::SessionState,
    subscriptions::OpenError,
};

/// Starts a pairing, offline. Show `permissions`, then approve exactly them. A link that is not `bunker://` is
/// `invalid`, as is one MDK cannot use.
#[tauri::command]
#[specta::specta]
pub async fn start_remote_signer_pairing(
    method: RemoteSignerMethod,
    runtime: State<'_, AppRuntime>,
    signers: State<'_, RemoteSigners>,
) -> Result<RemoteSignerPairing, OpenError> {
    let lease = runtime.lease_for_user().await?;
    Ok(signers.start(&lease, method).await?)
}

/// Approves the grants the user reviewed. Any other set is `permissionApprovalRequired`.
#[tauri::command]
#[specta::specta]
pub async fn approve_remote_signer_pairing(
    pairing_id: u32,
    permissions: Nip46Permissions,
    signers: State<'_, RemoteSigners>,
) -> Result<(), OpenError> {
    let session = signers.pairing(pairing_id)?;
    Ok(nip46::approve(&session, permissions).await?)
}

/// For a connection code: the `nostrconnect://` link to show as a QR code, once MDK listens for the signer. It holds the
/// pairing's secret: never log it, and show it only while the pairing is under way.
#[tauri::command]
#[specta::specta]
pub async fn remote_signer_pairing_offer(
    pairing_id: u32,
    signers: State<'_, RemoteSigners>,
) -> Result<SecretText, OpenError> {
    let session = signers.pairing(pairing_id)?;
    Ok(nip46::offer(&session).await?)
}

/// Pairs and checks the signer's account; answers its hex id. Takes up to 90 seconds; read the status meanwhile for a
/// browser check. Changes no account.
#[tauri::command]
#[specta::specta]
pub async fn connect_remote_signer_pairing(
    pairing_id: u32,
    signers: State<'_, RemoteSigners>,
) -> Result<String, OpenError> {
    let session = signers.pairing(pairing_id)?;
    let user = session
        .connect_async()
        .await
        .map_err(crate::error::CommandError::from)?;
    Ok(user)
}

/// The pairing's status, read locally. Read it every half second while `connect` runs.
#[tauri::command]
#[specta::specta]
pub async fn remote_signer_pairing_status(
    pairing_id: u32,
    signers: State<'_, RemoteSigners>,
) -> Result<Nip46Status, OpenError> {
    Ok(signers.pairing(pairing_id)?.status().into())
}

/// The user is back from the signer's page. The signer's own answer still completes the request.
#[tauri::command]
#[specta::specta]
pub async fn complete_remote_signer_pairing_approval(
    pairing_id: u32,
    request_id: String,
    signers: State<'_, RemoteSigners>,
) -> Result<Nip46Status, OpenError> {
    let session = signers.pairing(pairing_id)?;
    // A stale request is ignored: the status shows what is current.
    let _ = session.complete_auth(&request_id);
    Ok(session.status().into())
}

/// Ends a pairing that was not handed to an account. Interrupts its `connect`.
#[tauri::command]
#[specta::specta]
pub async fn cancel_remote_signer_pairing(
    pairing_id: u32,
    signers: State<'_, RemoteSigners>,
) -> Result<(), OpenError> {
    signers.cancel(pairing_id);
    Ok(())
}

/// Signs in with the account of a connected pairing, and makes it the active one. The account keeps the session.
#[tauri::command]
#[specta::specta]
pub async fn sign_in_with_remote_signer(
    pairing_id: u32,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    accounts: State<'_, Accounts>,
    signers: State<'_, RemoteSigners>,
) -> Result<SignedInAccount, OpenError> {
    Box::pin(signers.sign_in(&runtime, &session, &accounts, pairing_id)).await
}

/// Gives an account the session of a connected pairing with its signer, in place of the one it had.
#[tauri::command]
#[specta::specta]
pub async fn pair_remote_signer_again(
    pairing_id: u32,
    account_ref: String,
    runtime: State<'_, AppRuntime>,
    accounts: State<'_, Accounts>,
    signers: State<'_, RemoteSigners>,
) -> Result<(), OpenError> {
    let lease = runtime.lease_for_user().await?;
    signers
        .pair_again(&lease, &accounts, pairing_id, &account_ref)
        .await?;
    accounts.announce(&lease).await;
    Ok(())
}

/// The status of an account's signer, read locally; none for an account that does not sign with one. Read it every two
/// seconds while it is shown.
#[tauri::command]
#[specta::specta]
pub async fn remote_signer_status(
    account_ref: String,
    runtime: State<'_, AppRuntime>,
) -> Result<Option<RemoteSignerAccountStatus>, OpenError> {
    let lease = runtime.lease()?;
    Ok(nip46::account_status(&lease, &account_ref).await?)
}

/// Connects the account's signer again. The status tells how that went.
#[tauri::command]
#[specta::specta]
pub async fn reconnect_remote_signer(
    account_ref: String,
    runtime: State<'_, AppRuntime>,
) -> Result<RemoteSignerAccountStatus, OpenError> {
    let lease = runtime.lease_for_user().await?;
    Ok(nip46::reconnect(&lease, &account_ref).await?)
}

/// The grants to review again, for an account in `permissionReview`.
#[tauri::command]
#[specta::specta]
pub async fn review_remote_signer_permissions(
    account_ref: String,
    runtime: State<'_, AppRuntime>,
) -> Result<Nip46Permissions, OpenError> {
    let lease = runtime.lease()?;
    Ok(nip46::review_permissions(&lease, &account_ref).await?)
}

/// Approves the grants the user reviewed, then reconnects so that signing resumes.
#[tauri::command]
#[specta::specta]
pub async fn approve_remote_signer_permissions(
    account_ref: String,
    permissions: Nip46Permissions,
    runtime: State<'_, AppRuntime>,
) -> Result<RemoteSignerAccountStatus, OpenError> {
    let lease = runtime.lease_for_user().await?;
    Ok(nip46::approve_permissions(&lease, &account_ref, permissions).await?)
}

/// The user is back from the signer's page, for an account in `approvalNeeded`.
#[tauri::command]
#[specta::specta]
pub async fn complete_remote_signer_approval(
    account_ref: String,
    request_id: String,
    runtime: State<'_, AppRuntime>,
) -> Result<RemoteSignerAccountStatus, OpenError> {
    let lease = runtime.lease()?;
    Ok(nip46::complete_approval(&lease, &account_ref, &request_id).await?)
}

/// Ends this device's pairing and keeps the account: the signer is asked to forget this device. `pairingEnded` after.
#[tauri::command]
#[specta::specta]
pub async fn disconnect_remote_signer(
    account_ref: String,
    runtime: State<'_, AppRuntime>,
) -> Result<RemoteSignerAccountStatus, OpenError> {
    let lease = runtime.lease_for_user().await?;
    Ok(nip46::disconnect(&lease, &account_ref).await?)
}

/// Removes the account's pairing here only, without asking the signer. The account and its history stay.
#[tauri::command]
#[specta::specta]
pub async fn remove_remote_signer(
    account_ref: String,
    runtime: State<'_, AppRuntime>,
) -> Result<(), OpenError> {
    let lease = runtime.lease_for_user().await?;
    Ok(nip46::remove(&lease, &account_ref).await?)
}

area_commands!($ nip46 [
    start_remote_signer_pairing,
    approve_remote_signer_pairing,
    remote_signer_pairing_offer,
    connect_remote_signer_pairing,
    remote_signer_pairing_status,
    complete_remote_signer_pairing_approval,
    cancel_remote_signer_pairing,
    sign_in_with_remote_signer,
    pair_remote_signer_again,
    remote_signer_status,
    reconnect_remote_signer,
    review_remote_signer_permissions,
    approve_remote_signer_permissions,
    complete_remote_signer_approval,
    disconnect_remote_signer,
    remove_remote_signer,
]);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../nip46/command_tests.rs"]
mod command_tests;
