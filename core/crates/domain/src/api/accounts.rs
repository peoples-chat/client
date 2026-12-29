// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/account.rs (account lifecycle and keys)
//! Accounts: list, create, sign in and out, wipe, export keys. See docs/accounts.md.

use zeroize::Zeroizing;

use crate::{
    Core,
    accounts::{self},
    error::CommandError,
    subscriptions::Opening,
};
pub use crate::{
    accounts::{
        AccountAttention, AccountList, AccountSetupReadiness, CreatedIdentity, SecretText,
        SignedInAccount, UserProfile,
    },
    api::Sink,
    subscriptions::{OpenError, OpenedSubscription},
};

crate::api! { $ accounts as accounts_api;
    /// The accounts on this device.
    async fn list_accounts(core) -> Result<AccountList, OpenError>;

    /// Creates an identity with that profile, or with one MDK makes up, and makes it the active account.
    async fn create_identity(core, profile: Option<UserProfile>) -> Result<CreatedIdentity, OpenError>;

    /// How far an account's setup is. Reads local state only.
    async fn account_setup_readiness(core, account_ref: String) -> Result<AccountSetupReadiness, OpenError>;

    /// For a retry after a sign-up's setup did not finish: starts MDK again when the setup is `localReady` or
    /// `publishing`, which resumes it. True when it did. Then wait with `account_setup_readiness`.
    async fn resume_account_setup(core, account_ref: String) -> Result<bool, OpenError>;

    /// The same after `AccountSetupRecoveryRequired`, with the user's consent to what may stay on relays.
    async fn login_recovering_incomplete_setup(core, nsec: String, acknowledge_possible_key_package_orphan: bool)
        -> Result<SignedInAccount, OpenError>;

    /// The raw private key (`nsec1…`). Ask the user first: MDK logs it, and marks the key as handled insecurely for good.
    async fn reveal_nsec(core, account_ref: String) -> Result<SecretText, OpenError>;

    /// The private key encrypted with a password (NIP-49, `ncryptsec1…`).
    async fn export_encrypted_secret_key(core, account_ref: String, passphrase: String)
        -> Result<SecretText, OpenError>;

    /// Follows the unread counts of every signed-in account. It belongs to no account, so it outlives a switch.
    async fn open_account_attention(core, channel: Sink<AccountAttention>)
        -> Result<OpenedSubscription<AccountAttention>, OpenError>;
}

pub async fn list_accounts(core: &Core) -> Result<AccountList, OpenError> {
    core.accounts().list(core.runtime(), core.session()).await
}

pub async fn create_identity(
    core: &Core,
    profile: Option<UserProfile>,
) -> Result<CreatedIdentity, OpenError> {
    Box::pin(
        core.accounts()
            .create(core.runtime(), core.session(), profile),
    )
    .await
}

pub async fn account_setup_readiness(
    core: &Core,
    account_ref: String,
) -> Result<AccountSetupReadiness, OpenError> {
    let lease = core.runtime().lease()?;
    Ok(accounts::setup_readiness(&lease, account_ref).await?)
}

pub async fn resume_account_setup(core: &Core, account_ref: String) -> Result<bool, OpenError> {
    let lease = core.runtime().lease_for_user().await?;
    Ok(Box::pin(accounts::resume_setup(&lease, account_ref)).await?)
}

pub async fn login_recovering_incomplete_setup(
    core: &Core,
    nsec: String,
    acknowledge_possible_key_package_orphan: bool,
) -> Result<SignedInAccount, OpenError> {
    Box::pin(core.accounts().login_recovering(
        core.runtime(),
        core.session(),
        Zeroizing::new(nsec),
        acknowledge_possible_key_package_orphan,
    ))
    .await
}

pub async fn reveal_nsec(core: &Core, account_ref: String) -> Result<SecretText, OpenError> {
    let lease = core.runtime().lease_for_user().await?;
    Ok(accounts::reveal_nsec(&lease, account_ref).await?)
}

pub async fn export_encrypted_secret_key(
    core: &Core,
    account_ref: String,
    passphrase: String,
) -> Result<SecretText, OpenError> {
    let passphrase = Zeroizing::new(passphrase);
    let lease = core.runtime().lease_for_user().await?;
    Ok(accounts::export_encrypted_secret_key(&lease, account_ref, passphrase).await?)
}

pub async fn open_account_attention(
    core: &Core,
    channel: Sink<AccountAttention>,
) -> Result<OpenedSubscription<AccountAttention>, OpenError> {
    let ticket = core.registry().ticket(core.registry().app_scope())?;
    let source = core
        .runtime()
        .lease()?
        .runtime
        .subscribe_account_attention()
        .await
        .map_err(CommandError::from)?;
    let projection = core.accounts().attention();
    core.registry().open(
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
