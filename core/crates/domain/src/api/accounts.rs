// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/account.rs (account lifecycle and keys)
//! Accounts: list, create, sign in and out, wipe, export keys. See docs/accounts.md.

use std::io;

use zeroize::Zeroizing;

use crate::{
    Core,
    accounts::{self, FollowingActive},
    backup::{Backups, now_ms},
    error::CommandError,
    ports::CoreEvent,
    radio::overlay::{Fed, Replay},
    session::settings::SettingsStore,
    subscriptions::Opening,
};
pub use crate::{
    accounts::{
        AccountAttention, AccountList, AccountNext, AccountSetupReadiness, CreatedIdentity,
        RemovedAccount, SecretText, SignedInAccount, SignedOutAccount, UserProfile,
    },
    api::Sink,
    backup::{BackedUp, BackupCard, BackupWay, ProfileBackup, ProfileBackupChanged},
    ipc::U64Text,
    session::settings::SettingsError,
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

    /// Signs an account out, and keeps its data here.
    async fn sign_out(core, account_ref: String) -> Result<SignedOutAccount, OpenError>;

    /// Removes an account and all its data from this device. Can take a minute.
    async fn remove_account(core, account_ref: String) -> Result<RemovedAccount, OpenError>;

    /// Removes an account and all its data from this device without the network: no group is left and no key package
    /// deleted. For an unfinished sign-up, or an account whose groups its other devices keep.
    async fn remove_account_locally(core, account_ref: String) -> Result<RemovedAccount, OpenError>;

    /// Erases every account and everything else the app keeps in its storage folder, without the network, and leaves the
    /// runtime running and empty. The answer is where the app goes: onboarding. Retry after a failure. From its start
    /// the erase is pending, also over a restart, until `finish_app_data_erasure`.
    async fn erase_app_data(core) -> Result<AccountNext, OpenError>;

    /// Whether an erase of everything was begun and is not finished (`AppDataErasureState`). While it is, nothing else
    /// may begin: the accounts that are left are not for use, and the erase is tried again.
    fn app_data_erasure_pending(core) -> bool;

    /// The erase is finished: `erase_app_data` answered, and the page has emptied what the web view keeps.
    fn finish_app_data_erasure(core);

    /// The raw private key (`nsec1…`). Ask the user first: MDK logs it, and marks the key as handled insecurely for good.
    async fn reveal_nsec(core, account_ref: String) -> Result<SecretText, OpenError>;

    /// The private key encrypted with a password (NIP-49, `ncryptsec1…`).
    async fn export_encrypted_secret_key(core, account_ref: String, passphrase: String)
        -> Result<SecretText, OpenError>;

    /// Follows the unread counts of every signed-in account. It belongs to no account, so it outlives a switch.
    async fn open_account_attention(core, channel: Sink<AccountAttention>)
        -> Result<OpenedSubscription<AccountAttention>, OpenError>;

    /// What this device knows of the profile's backup. `profileBackupChanged` tells when it changes.
    async fn profile_backup(core, account_id_hex: String) -> ProfileBackup;

    /// The profile's protected copy was saved as a file or shown as a code, now.
    async fn mark_profile_backed_up(core, account_id_hex: String, way: BackupWay)
        -> Result<ProfileBackup, SettingsError>;

    /// Whether the chat list of the scope offers the backup now (#410): after the profile's first real chat, once, and
    /// once more a week later; never once it is backed up, nor for a key this device does not hold. Asked again when
    /// `profileBackupChanged` tells of the profile, and at `againAtMs`.
    async fn backup_card(core, scope_id: U64Text) -> Result<BackupCard, OpenError>;

    /// The chat list showed the card: one of its two offers.
    async fn backup_card_shown(core, scope_id: U64Text) -> Result<(), OpenError>;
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

pub async fn sign_out(core: &Core, account_ref: String) -> Result<SignedOutAccount, OpenError> {
    account_left(core, &account_ref).await;
    let exit = core.push().begin_exit(&account_ref).await;
    let left = Box::pin(
        core.accounts()
            .sign_out(core.runtime(), core.session(), &account_ref),
    )
    .await;
    exit.finish(left.is_err()).await;
    left
}

pub async fn remove_account(core: &Core, account_ref: String) -> Result<RemovedAccount, OpenError> {
    account_left(core, &account_ref).await;
    let exit = core.push().begin_exit(&account_ref).await;
    let left = core
        .accounts()
        .remove(core.runtime(), core.session(), &account_ref)
        .await;
    let stayed = left.as_ref().map_or(true, |left| !left.removed);
    exit.finish(stayed).await;
    left
}

pub async fn remove_account_locally(
    core: &Core,
    account_ref: String,
) -> Result<RemovedAccount, OpenError> {
    account_left(core, &account_ref).await;
    let exit = core.push().begin_exit(&account_ref).await;
    let left = core
        .accounts()
        .remove_locally(core.runtime(), core.session(), &account_ref)
        .await;
    exit.finish(left.is_err()).await;
    left
}

pub fn app_data_erasure_pending(core: &Core) -> bool {
    SettingsStore::in_folder(core.device_folder()).erasing()
}

pub fn finish_app_data_erasure(core: &Core) {
    // A mark that cannot be taken away asks for the erase again, which erases nothing more.
    let _ = SettingsStore::in_folder(core.device_folder()).set_erasing(false);
}

pub async fn erase_app_data(core: &Core) -> Result<AccountNext, OpenError> {
    // Before anything goes: an app that is closed half way finds the erase still owed. Without a place to write it
    // the erase is as it was before the mark: begun again by the user.
    let _ = SettingsStore::in_folder(core.device_folder()).set_erasing(true);
    let labels = match core.runtime().lease() {
        Ok(lease) => accounts::all(&lease).await.unwrap_or_default(),
        Err(_) => Vec::new(),
    };
    let mut exits = Vec::with_capacity(labels.len());
    for label in &labels {
        core.local_notifications().account_left(label);
        exits.push(core.push().begin_exit(label).await);
    }
    let erased = core.accounts().erase(core.runtime(), core.session()).await;
    for exit in exits {
        exit.finish(erased.is_err()).await;
    }
    // The pages it kept, and its choice of previews, which the files went with (LinkPreviewLoader.clearCache).
    core.link_previews().clear();
    if erased.is_ok() {
        // The device's settings are a new device's again, but for the mark of this erase. A file that stays is the
        // next erase's to remove: nothing in it is anybody's secret.
        let _ = SettingsStore::in_folder(core.device_folder()).clear();
        // The app lock's choices were in it: the lock is off, without asking (`AppLock.reset`).
        core.app_lock().reset().await;
        // A sign-up on its way made an account that is gone now.
        core.sign_up().forget();
        core.root().forget();
    }
    erased
}

/// An account leaves: its waiting notifications go. They are kept by the account's own label, as MDK names it in a
/// notification, while the page may name the account by its hex id or `npub` (White Noise cancels with the account's
/// own ref). An account that cannot be found has none.
async fn account_left(core: &Core, account_ref: &str) {
    let notifications = core.local_notifications();
    let Ok(lease) = core.runtime().lease_for_user().await else {
        return notifications.account_left(account_ref);
    };
    match accounts::resolve(&lease, account_ref).await {
        Ok(account) => notifications.account_left(&account.label),
        Err(_) => notifications.account_left(account_ref),
    }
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
    // What is unread elsewhere is told again when another account is active.
    let (_, root) = core.root().follow();
    let active = root.clone();
    let snapshot = source.snapshot.clone();
    let mut replay = Replay::new(snapshot.clone());
    core.registry().open(
        ticket,
        Opening {
            snapshot: Fed::Native(snapshot),
            source: FollowingActive::new(source, root),
            commands: (),
            convert: move |item| {
                let active = active.borrow().active_account_id().map(str::to_owned);
                projection.project(replay.take(item), active.as_deref())
            },
            sink: channel,
        },
    )
}

/// Reads or writes what is known of the backups, off the thread that answers the page. Without a folder for it nothing
/// is known, and nothing can be kept.
async fn backups<T: Send + 'static>(
    core: &Core,
    work: impl FnOnce(Backups) -> io::Result<T> + Send + 'static,
) -> io::Result<T> {
    let nowhere = || io::Error::from(io::ErrorKind::NotFound);
    let store = Backups::in_folder(core.runtime().host().app_data().ok_or_else(nowhere)?);
    tokio::task::spawn_blocking(move || work(store))
        .await
        .map_err(io::Error::other)?
}

/// Tells the profile's row, page and card to ask again.
fn backup_changed(core: &Core, account_id_hex: String) {
    core.events()
        .tell(CoreEvent::ProfileBackupChanged(ProfileBackupChanged {
            account_id_hex,
        }));
}

pub async fn profile_backup(core: &Core, account_id_hex: String) -> ProfileBackup {
    let record = backups(core, move |store| Ok(store.of(&account_id_hex)));
    record.await.unwrap_or_default().backup()
}

pub async fn mark_profile_backed_up(
    core: &Core,
    account_id_hex: String,
    way: BackupWay,
) -> Result<ProfileBackup, SettingsError> {
    let account = account_id_hex.clone();
    let at = now_ms();
    let changed = backups(core, move |store| store.backed_up(&account, way, at)).await?;
    if changed {
        backup_changed(core, account_id_hex);
    }
    Ok(ProfileBackup {
        backed_up: Some(BackedUp {
            way,
            at_ms: crate::chats::list::EpochMs(at),
        }),
    })
}

pub async fn backup_card(core: &Core, scope_id: U64Text) -> Result<BackupCard, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let account = scope.account().account_id_hex.clone();
    let reader = account.clone();
    let record = backups(core, move |store| Ok(store.of(&reader)));
    let record = record.await.unwrap_or_default();
    let now = now_ms();
    let card = record.card(true, now);
    if !card.due && card.again_at_ms.is_none() {
        return Ok(card);
    }
    // The accounts are read only when the card would otherwise be offered.
    let list = core.accounts().list(core.runtime(), core.session()).await?;
    let holds_key = list
        .accounts
        .iter()
        .any(|item| item.account_id_hex == account && item.local_signing);
    Ok(record.card(holds_key, now))
}

pub async fn backup_card_shown(core: &Core, scope_id: U64Text) -> Result<(), OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let account = scope.account().account_id_hex.clone();
    let writer = account.clone();
    let at = now_ms();
    // Nothing to say when it cannot be written: the card is offered again next time, as before it was shown.
    if let Ok(true) = backups(core, move |store| store.offered(&writer, at)).await {
        backup_changed(core, account);
    }
    Ok(())
}
