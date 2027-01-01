// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/nip46.rs (Nip46SessionFfi and the nip46_* calls of
// Marmot), as whitenoise-android's state/AppStateRemoteSigners.kt, AppStateExternalSigners.kt and
// ui/onboarding/remotesigner/RemoteSignerPairing.kt call them
//! Remote signers (NIP-46). A pairing is started, its grants approved, and its signer connected; then it signs in, or
//! pairs an existing account again. An account's session is read back, reconnected, reviewed and ended by account. What
//! fails is `Nip46` with MDK's reason. See docs/remote-signer.md.

use crate::{
    Core,
    nip46::{self},
};
pub use crate::{
    accounts::{SecretText, SignedInAccount},
    nip46::{
        Nip46Permissions, Nip46Status, RemoteSignerAccountStatus, RemoteSignerMethod,
        RemoteSignerPairing,
        flow::{
            Grant, GrantGroup, GrantGroupView, GrantKind, Nip46Review, PairedAccount,
            PairingAnswer, PairingCommand, PairingFailure, PairingLinkError, PairingMethod,
            PairingStep, PairingView,
        },
    },
    subscriptions::{OpenError, OpenedSubscription},
};

#[path = "nip46_flow.rs"]
mod flow;
pub use flow::{open_remote_signer_flow, send_remote_signer_flow};

crate::api! { $ nip46 as nip46_api;
    /// Begins the pairing with a remote signer that the page shows, and follows it; any before it ends. `repair`: the
    /// account that pairs again, which a signer for another account is refused for; otherwise the pairing signs in.
    /// `link`: a bunker link from the key field, which goes straight to its review. Letting it go ends the pairing,
    /// unless it is signing in.
    async fn open_remote_signer_flow(core, repair: Option<String>, link: Option<String>, channel: Sink<PairingView>)
        -> Result<OpenedSubscription<PairingView>, OpenError>;

    /// Sends the pairing one thing the user did. `handled` is false for a `back` with nothing to go back to.
    async fn send_remote_signer_flow(core, command: PairingCommand) -> PairingAnswer;

    /// Starts a pairing, offline. Show `permissions`, then approve exactly them. A link that is not `bunker://` is
    /// `invalid`, as is one MDK cannot use.
    async fn start_remote_signer_pairing(core, method: RemoteSignerMethod) -> Result<RemoteSignerPairing, OpenError>;

    /// Approves the grants the user reviewed. Any other set is `permissionApprovalRequired`.
    async fn approve_remote_signer_pairing(core, pairing_id: u32, permissions: Nip46Permissions)
        -> Result<(), OpenError>;

    /// For a connection code: the `nostrconnect://` link to show as a QR code, once MDK listens for the signer. It holds the
    /// pairing's secret: never log it, and show it only while the pairing is under way.
    async fn remote_signer_pairing_offer(core, pairing_id: u32) -> Result<SecretText, OpenError>;

    /// Pairs and checks the signer's account; answers its hex id. Takes up to 90 seconds; read the status meanwhile for a
    /// browser check. Changes no account.
    async fn connect_remote_signer_pairing(core, pairing_id: u32) -> Result<String, OpenError>;

    /// The pairing's status, read locally. Read it every half second while `connect` runs.
    async fn remote_signer_pairing_status(core, pairing_id: u32) -> Result<Nip46Status, OpenError>;

    /// The user is back from the signer's page. The signer's own answer still completes the request.
    async fn complete_remote_signer_pairing_approval(core, pairing_id: u32, request_id: String)
        -> Result<Nip46Status, OpenError>;

    /// Ends a pairing that was not handed to an account. Interrupts its `connect`.
    async fn cancel_remote_signer_pairing(core, pairing_id: u32) -> Result<(), OpenError>;

    /// Signs in with the account of a connected pairing, and makes it the active one. The account keeps the session.
    async fn sign_in_with_remote_signer(core, pairing_id: u32) -> Result<SignedInAccount, OpenError>;

    /// Gives an account the session of a connected pairing with its signer, in place of the one it had.
    async fn pair_remote_signer_again(core, pairing_id: u32, account_ref: String) -> Result<(), OpenError>;

    /// The status of an account's signer, read locally; none for an account that does not sign with one. Read it every two
    /// seconds while it is shown.
    async fn remote_signer_status(core, account_ref: String) -> Result<Option<RemoteSignerAccountStatus>, OpenError>;

    /// Connects the account's signer again. The status tells how that went.
    async fn reconnect_remote_signer(core, account_ref: String) -> Result<RemoteSignerAccountStatus, OpenError>;

    /// The grants to review again, for an account in `permissionReview`, by group.
    async fn review_remote_signer_permissions(core, account_ref: String) -> Result<Nip46Review, OpenError>;

    /// Approves the grants the user reviewed, then reconnects so that signing resumes.
    async fn approve_remote_signer_permissions(core, account_ref: String, permissions: Nip46Permissions)
        -> Result<RemoteSignerAccountStatus, OpenError>;

    /// The user is back from the signer's page, for an account in `approvalNeeded`.
    async fn complete_remote_signer_approval(core, account_ref: String, request_id: String)
        -> Result<RemoteSignerAccountStatus, OpenError>;

    /// Ends this device's pairing and keeps the account: the signer is asked to forget this device. `pairingEnded` after.
    async fn disconnect_remote_signer(core, account_ref: String) -> Result<RemoteSignerAccountStatus, OpenError>;

    /// Removes the account's pairing here only, without asking the signer. The account and its history stay.
    async fn remove_remote_signer(core, account_ref: String) -> Result<(), OpenError>;
}

pub async fn start_remote_signer_pairing(
    core: &Core,
    method: RemoteSignerMethod,
) -> Result<RemoteSignerPairing, OpenError> {
    let lease = core.runtime().lease_for_user().await?;
    Ok(core.remote_signers().start(&lease, method).await?)
}

pub async fn approve_remote_signer_pairing(
    core: &Core,
    pairing_id: u32,
    permissions: Nip46Permissions,
) -> Result<(), OpenError> {
    let session = core.remote_signers().pairing(pairing_id)?;
    Ok(nip46::approve(&session, permissions).await?)
}

pub async fn remote_signer_pairing_offer(
    core: &Core,
    pairing_id: u32,
) -> Result<SecretText, OpenError> {
    let session = core.remote_signers().pairing(pairing_id)?;
    Ok(nip46::offer(&session).await?)
}

pub async fn connect_remote_signer_pairing(
    core: &Core,
    pairing_id: u32,
) -> Result<String, OpenError> {
    let session = core.remote_signers().pairing(pairing_id)?;
    let user = session
        .connect_async()
        .await
        .map_err(crate::error::CommandError::from)?;
    Ok(user)
}

pub async fn remote_signer_pairing_status(
    core: &Core,
    pairing_id: u32,
) -> Result<Nip46Status, OpenError> {
    Ok(core.remote_signers().pairing(pairing_id)?.status().into())
}

pub async fn complete_remote_signer_pairing_approval(
    core: &Core,
    pairing_id: u32,
    request_id: String,
) -> Result<Nip46Status, OpenError> {
    let session = core.remote_signers().pairing(pairing_id)?;
    // A stale request is ignored: the status shows what is current.
    let _ = session.complete_auth(&request_id);
    Ok(session.status().into())
}

pub async fn cancel_remote_signer_pairing(core: &Core, pairing_id: u32) -> Result<(), OpenError> {
    core.remote_signers().cancel(pairing_id);
    Ok(())
}

pub async fn sign_in_with_remote_signer(
    core: &Core,
    pairing_id: u32,
) -> Result<SignedInAccount, OpenError> {
    Box::pin(core.remote_signers().sign_in(
        core.runtime(),
        core.session(),
        core.accounts(),
        pairing_id,
    ))
    .await
}

pub async fn pair_remote_signer_again(
    core: &Core,
    pairing_id: u32,
    account_ref: String,
) -> Result<(), OpenError> {
    let lease = core.runtime().lease_for_user().await?;
    core.remote_signers()
        .pair_again(&lease, core.accounts(), pairing_id, &account_ref)
        .await?;
    core.accounts().announce(&lease).await;
    Ok(())
}

pub async fn remote_signer_status(
    core: &Core,
    account_ref: String,
) -> Result<Option<RemoteSignerAccountStatus>, OpenError> {
    let lease = core.runtime().lease()?;
    Ok(nip46::account_status(&lease, &account_ref).await?)
}

pub async fn reconnect_remote_signer(
    core: &Core,
    account_ref: String,
) -> Result<RemoteSignerAccountStatus, OpenError> {
    let lease = core.runtime().lease_for_user().await?;
    Ok(nip46::reconnect(&lease, &account_ref).await?)
}

pub async fn review_remote_signer_permissions(
    core: &Core,
    account_ref: String,
) -> Result<Nip46Review, OpenError> {
    let lease = core.runtime().lease()?;
    let permissions = nip46::review_permissions(&lease, &account_ref).await?;
    Ok(Nip46Review::of(permissions))
}

pub async fn approve_remote_signer_permissions(
    core: &Core,
    account_ref: String,
    permissions: Nip46Permissions,
) -> Result<RemoteSignerAccountStatus, OpenError> {
    let lease = core.runtime().lease_for_user().await?;
    Ok(nip46::approve_permissions(&lease, &account_ref, permissions).await?)
}

pub async fn complete_remote_signer_approval(
    core: &Core,
    account_ref: String,
    request_id: String,
) -> Result<RemoteSignerAccountStatus, OpenError> {
    let lease = core.runtime().lease()?;
    Ok(nip46::complete_approval(&lease, &account_ref, &request_id).await?)
}

pub async fn disconnect_remote_signer(
    core: &Core,
    account_ref: String,
) -> Result<RemoteSignerAccountStatus, OpenError> {
    let lease = core.runtime().lease_for_user().await?;
    Ok(nip46::disconnect(&lease, &account_ref).await?)
}

pub async fn remove_remote_signer(core: &Core, account_ref: String) -> Result<(), OpenError> {
    let lease = core.runtime().lease_for_user().await?;
    Ok(nip46::remove(&lease, &account_ref).await?)
}
