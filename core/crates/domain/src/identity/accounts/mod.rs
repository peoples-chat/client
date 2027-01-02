// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Core/WorkspaceState+Account.swift, AccountExit.swift and
// LoginIdentityDraft.swift, whitenoise-ios/whitenoise-ios/Settings/WipeReport.swift (removedLocalAccount),
// whitenoise-ios/whitenoise-ios/Core/AppState.swift (eraseAppData, removeUnfinishedSignUpAccount, completeAccountExit),
// and MDK v0.19.0's crates/marmot-uniffi/src/commands/account.rs
//! Accounts: listing, creating, signing in and out, removing, exporting keys. See docs/accounts.md.

mod attention;
mod roster;
mod types;

pub use attention::{
    AccountAttention, AccountAttentionEntry, AccountAttentionState, AccountAttentionUnavailable,
    AttentionProjection, FollowingActive,
};
pub use types::*;

use std::{fs, future::Future, io, path::Path, sync::Arc};

use marmot_app::{AccountSetupRequest, SignOutOptions};
use unicode_segmentation::UnicodeSegmentation;
use zeroize::Zeroizing;

use self::roster::{AccountRoster, Change};
use crate::{
    error::CommandError,
    ids::endpoints,
    notify::{PreferencesStore, preferences as notify},
    runtime::{
        AppRuntime, OpenRuntime, RuntimeError, RuntimeErrorCode, RuntimeLease, deployment,
        storage_root,
    },
    scope::{AccountScope, AccountScopeInfo, ScopeAccount, SessionState, SwitchRequest},
    subscriptions::OpenError,
};

/// Named in MDK's audit log when a key leaves it.
const REVEAL_CALLER: &str = "peoples_chat::accounts::reveal_nsec";
const EXPORT_CALLER: &str = "peoples_chat::accounts::export_encrypted_secret_key";

/// What the front end is told without having asked.
pub enum Notice {
    Accounts(AccountList),
    Scope(Option<AccountScopeInfo>),
    Removed(AccountRemoved),
}

type Notify = Arc<dyn Fn(Notice) + Send + Sync>;

/// The accounts area's state. A handle: its copies are the same state.
#[derive(Clone)]
pub struct Accounts {
    roster: Arc<AccountRoster>,
    attention: AttentionProjection,
    notify: Notify,
}

/// `active` is the active account's id. Which account comes next is the root's to decide (session/root/,
/// docs/ui-decisions.md #23), so the accounts only say whether there is one to choose. With none
/// signed in there is nothing to show but onboarding, even if accounts that were signed out are kept here.
fn destination(active: Option<&str>, accounts: &[AccountItem]) -> AccountNext {
    let mut signed_in = accounts.iter().filter(|account| !account.signed_out);
    if signed_in
        .clone()
        .any(|account| Some(account.account_id_hex.as_str()) == active)
    {
        AccountNext::Stay
    } else if signed_in.next().is_some() {
        AccountNext::Choose
    } else {
        AccountNext::Onboarding
    }
}

impl Accounts {
    pub fn new(notify: Notify) -> Self {
        Self {
            roster: Arc::default(),
            attention: AttentionProjection::default(),
            notify,
        }
    }

    pub fn attention(&self) -> AttentionProjection {
        self.attention.clone()
    }

    /// The accounts. An active account that is not signed in is left: another device unlinked it while nobody heard of
    /// it, or a switch to it was under way when it was signed out or removed.
    /// The ids of this device's accounts, signed in or not, as the page was last told (`list`).
    pub async fn listed_ids(&self) -> Vec<String> {
        self.roster.listed_ids().await
    }

    pub async fn list(
        &self,
        runtime: &AppRuntime,
        session: &SessionState,
    ) -> Result<AccountList, OpenError> {
        // A change that runs decides itself, and may sign an account in after this read. Only an unlink is for good.
        let quiet = self.roster.change_if_none_runs();
        let lease = runtime.lease_for_user().await?;
        let list = self.roster.reload(&lease).await?;
        if let Some(scope) = session.active_scope() {
            let id = &scope.account().account_id_hex;
            let unlinked = list
                .accounts
                .iter()
                .any(|account| account.unlinked && account.account_id_hex == *id);
            if unlinked || (quiet.is_some() && !list.is_signed_in(id)) {
                self.finish(session, &list).await;
            }
        }
        Ok(list)
    }

    /// Creates an identity and makes it the active account. MDK publishes it in the background.
    pub async fn create(
        &self,
        runtime: &AppRuntime,
        session: &SessionState,
        profile: Option<UserProfile>,
    ) -> Result<CreatedIdentity, OpenError> {
        let _change = self.roster.change().await;
        let request = session.request();
        let lease = runtime.lease_for_user().await?;
        let existing = roster::read(&lease).await?;
        let setup = setup_request(&lease, None);
        let created = match profile {
            Some(profile) => {
                lease
                    .runtime
                    .create_identity_local_ready_with_initial_profile(setup, profile.into())
                    .await?
            }
            None => lease.runtime.create_identity_local_ready(setup).await?,
        };
        // MDK resumes an earlier account that is still being published. That one was not created now.
        if existing
            .iter()
            .any(|account| account.label == created.account.label)
        {
            return Err(CommandError::AccountSetupRetryRequired.into());
        }
        let profile = created.profile.ok_or_else(|| CommandError::Runtime {
            details: "generated profile is unavailable".to_owned(),
        })?;
        let readiness = created.readiness.into();
        let entered = self
            .enter(&lease, session, request, &created.account.account_id_hex)
            .await?;
        Ok(CreatedIdentity {
            account: entered.account,
            scope: entered.scope,
            profile: profile.into(),
            readiness,
        })
    }

    /// Signs in with a private key, and makes its account the active one. For tests only: the app signs in through
    /// onboarding (src/identity/onboarding/), as White Noise does.
    #[cfg(test)]
    pub(crate) async fn login(
        &self,
        runtime: &AppRuntime,
        session: &SessionState,
        nsec: Zeroizing<String>,
    ) -> Result<SignedInAccount, OpenError> {
        let nsec = private_key(nsec)?;
        let _change = self.roster.change().await;
        let request = session.request();
        let lease = runtime.lease_for_user().await?;
        let setup = setup_request(&lease, Some(nsec));
        let created = lease.runtime.create_or_import_account(setup).await?;
        let entered = self
            .enter(&lease, session, request, &created.account.account_id_hex)
            .await?;
        Ok(entered)
    }

    /// The same for a setup an old version left incomplete, after the user agreed.
    pub async fn login_recovering(
        &self,
        runtime: &AppRuntime,
        session: &SessionState,
        nsec: Zeroizing<String>,
        acknowledged: bool,
    ) -> Result<SignedInAccount, OpenError> {
        let nsec = private_key(nsec)?;
        let _change = self.roster.change().await;
        let request = session.request();
        let lease = runtime.lease_for_user().await?;
        let setup = setup_request(&lease, Some(nsec));
        let created = lease
            .runtime
            .recover_incomplete_account_setup(setup, acknowledged)
            .await?;
        let entered = self
            .enter(&lease, session, request, &created.account.account_id_hex)
            .await?;
        Ok(entered)
    }

    /// Signs an account out and keeps its data here.
    pub async fn sign_out(
        &self,
        runtime: &AppRuntime,
        session: &SessionState,
        account_ref: &str,
    ) -> Result<SignedOutAccount, OpenError> {
        let _change = self.roster.change().await;
        let lease = runtime.lease_for_user().await?;
        let account = find(roster::read(&lease).await?, account_ref)?;
        // What shows the account ends before MDK takes its state away.
        let left = session.leave(&account.account_id_hex).await;
        let outcome = if account.signed_out {
            None
        } else {
            let options = SignOutOptions {
                delete_key_packages: true,
            };
            match lease.runtime.sign_out(&account.label, options).await {
                Ok(outcome) => Some(outcome.into()),
                Err(error) => {
                    self.come_back(session, left, account.scope_account()).await;
                    return Err(error.into());
                }
            }
        };
        let change = Change::SignedOut(account.account_id_hex.clone());
        let list = self.roster.settle(&lease, change).await;
        // MDK's cleanup can stop before the account is signed out: then it is still signed in, and can be tried again.
        let signed_out = !list.is_signed_in(&account.account_id_hex);
        let next = self.finish(session, &list).await;
        Ok(SignedOutAccount {
            signed_out,
            outcome,
            next,
        })
    }

    /// Removes an account and its data from this device. A signed-in one first leaves its chats, or leaves that to the
    /// account's other devices. One the user signed out has nothing left to tell the network; one that was unlinked goes
    /// through MDK's wipe, as MDK asks.
    pub async fn remove(
        &self,
        runtime: &AppRuntime,
        session: &SessionState,
        account_ref: &str,
    ) -> Result<RemovedAccount, OpenError> {
        let _change = self.roster.change().await;
        let lease = runtime.lease_for_user().await?;
        let Ok(account) = find(roster::read(&lease).await?, account_ref) else {
            // It is gone already, such as after a wipe that was asked for twice.
            let list = self.roster.reload(&lease).await?;
            return Ok(RemovedAccount {
                removed: true,
                outcome: None,
                next: self.finish(session, &list).await,
            });
        };
        let left = session.leave(&account.account_id_hex).await;
        let wiped = if account.signed_out && !account.unlinked {
            let accounts = lease.runtime.accounts();
            accounts.remove_account(&account.label).await.map(|_| None)
        } else {
            let wiped = lease.runtime.sign_out_and_wipe(&account.label).await;
            wiped.map(|outcome| Some(WipeOutcome::from(outcome)))
        };
        let outcome = match wiped.map_err(CommandError::from) {
            Ok(outcome) => outcome,
            // It is gone already.
            Err(CommandError::UnknownAccount { .. }) => None,
            Err(error) => {
                self.come_back(session, left, account.scope_account()).await;
                return Err(error.into());
            }
        };
        // MDK can stop before the data is gone, when a phone suspends the app. Only a list without the account tells.
        let completed = outcome
            .as_ref()
            .is_none_or(|outcome| outcome.local_cleanup.completed);
        let removed = completed
            || roster::read(&lease).await.is_ok_and(|accounts| {
                accounts
                    .iter()
                    .all(|other| other.account_id_hex != account.account_id_hex)
            });
        if !removed {
            let list = self.roster.reload(&lease).await.ok();
            let signed_in = list
                .as_ref()
                .is_none_or(|list| list.is_signed_in(&account.account_id_hex));
            if signed_in {
                self.come_back(session, left, account.scope_account()).await;
            }
            let next = match list {
                Some(list) => self.finish(session, &list).await,
                None if session.active_scope().is_some() => AccountNext::Stay,
                None => AccountNext::Choose,
            };
            return Ok(RemovedAccount {
                removed,
                outcome,
                next,
            });
        }
        self.forget(runtime, &account);
        let change = Change::Removed(account.account_id_hex);
        let list = self.roster.settle(&lease, change).await;
        let next = self.finish(session, &list).await;
        Ok(RemovedAccount {
            removed,
            outcome,
            next,
        })
    }

    /// Removes an account and its data from this device and tells nobody: no group is left, no key package deleted.
    /// Works offline and for any account, signed in or not, as White Noise's `removeAccount` does for an unfinished
    /// sign-up and for each account of an erasure.
    pub async fn remove_locally(
        &self,
        runtime: &AppRuntime,
        session: &SessionState,
        account_ref: &str,
    ) -> Result<RemovedAccount, OpenError> {
        let _change = self.roster.change().await;
        let lease = runtime.lease_for_user().await?;
        let Ok(account) = find(roster::read(&lease).await?, account_ref) else {
            let list = self.roster.reload(&lease).await?;
            return Ok(RemovedAccount {
                removed: true,
                outcome: None,
                next: self.finish(session, &list).await,
            });
        };
        let left = session.leave(&account.account_id_hex).await;
        if let Err(error) = remove_here(&lease, &account).await {
            self.come_back(session, left, account.scope_account()).await;
            return Err(error.into());
        }
        self.forget(runtime, &account);
        let change = Change::Removed(account.account_id_hex);
        let list = self.roster.settle(&lease, change).await;
        Ok(RemovedAccount {
            removed: true,
            outcome: None,
            next: self.finish(session, &list).await,
        })
    }

    /// Erases everything this app keeps on the device, as White Noise's `eraseAppData` does: every account is removed
    /// here only, without the network; then the runtime is closed, the storage folder emptied but for its lock file and
    /// the notification choices deleted, and the runtime opened again, empty. A failure leaves what is not erased yet,
    /// to be tried again.
    pub async fn erase(
        &self,
        runtime: &AppRuntime,
        session: &SessionState,
    ) -> Result<AccountNext, OpenError> {
        let _change = self.roster.change().await;
        let erased = self.erase_all(runtime, session).await;
        // What is left, for the app to show, whether or not it went well.
        let list = match runtime.lease() {
            Ok(lease) => self.roster.reload(&lease).await.ok(),
            Err(_) => None,
        };
        let next = match list {
            Some(list) => self.finish(session, &list).await,
            None => AccountNext::Onboarding,
        };
        erased.map(|()| next)
    }

    async fn erase_all(
        &self,
        runtime: &AppRuntime,
        session: &SessionState,
    ) -> Result<(), OpenError> {
        // An erasure that failed may have left a runtime that did not start. It needs one to remove the accounts.
        runtime.start().await?;
        let lease = runtime.lease()?;
        session.deactivate().await;
        (self.notify)(Notice::Scope(None));
        for account in roster::read(&lease).await? {
            remove_here(&lease, &account).await?;
            self.forget(runtime, &account);
        }
        if !roster::read(&lease).await?.is_empty() {
            return Err(CommandError::Runtime {
                details: "accounts are left".to_owned(),
            }
            .into());
        }
        drop(lease);
        let Some(app_data) = runtime.host().app_data().map(Path::to_owned) else {
            return Err(RuntimeError::from(RuntimeErrorCode::StorageRootUnavailable).into());
        };
        let (wiped, started) = runtime.erase(move || erase_files(&app_data)).await?;
        wiped.map_err(|error| match error.kind() {
            // Another process, such as the notification extension, has the folder open.
            io::ErrorKind::WouldBlock => CommandError::RuntimeBusy,
            kind => CommandError::Io {
                details: kind.to_string(),
            },
        })?;
        started?;
        Ok(())
    }

    /// What this device keeps of an account outside MDK goes with it: its chats' notification modes here, the files
    /// pictures were cut from, its names for others, what it deleted for itself, and the front end's own keys when it
    /// hears `accountRemoved`. As `ChatMuteStore.clearAll`
    /// and the rest of White Noise's `completeAccountExit` for a destructive exit.
    fn forget(&self, runtime: &AppRuntime, account: &AccountItem) {
        if let Some(folder) = runtime.host().app_data() {
            // The modes of a file that cannot be written name chats that nothing here reads again.
            let _ = PreferencesStore::in_folder(folder).clear_account(&account.account_id_hex);
            // Its invite tokens too: they could only ever accept chats of an account that is gone.
            let _ = crate::invites::InviteStore::in_folder(folder)
                .clear_account(&account.account_id_hex);
            // The files its pictures were cut from, and every group's, which no account can be told from: nothing
            // the user cut away stays behind an account.
            let _ = crate::people::originals::OriginalPictures::in_folder(folder).clear();
            // Its names for others. What the accounts that stay call it is theirs.
            let _ = crate::people::nicknames::Nicknames::in_folder(folder)
                .forget(&account.account_id_hex);
            // What it deleted for itself (`MessageHideStore.clearAll`).
            let _ = crate::conversation::hidden::HiddenMessages::in_folder(folder)
                .forget(&account.account_id_hex);
            // What this device knew of its backup.
            let _ = crate::backup::Backups::in_folder(folder).forget(&account.account_id_hex);
        }
        (self.notify)(Notice::Removed(AccountRemoved {
            label: account.label.clone(),
            account_id_hex: account.account_id_hex.clone(),
        }));
    }

    /// For another area's change of accounts: one at a time.
    pub async fn change(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.roster.change().await
    }

    /// Another area changed an account. A list that cannot be read is not told.
    pub async fn announce(&self, lease: &RuntimeLease<OpenRuntime>) {
        if let Ok(list) = self.roster.reload(lease).await {
            (self.notify)(Notice::Accounts(list));
        }
    }

    /// MDK says that another device unlinked this account, and has signed it out. While the runtime is not open nothing is
    /// done: the next `list` leaves it.
    pub async fn leave_unlinked(
        &self,
        runtime: &AppRuntime,
        session: &SessionState,
        account_id_hex: &str,
    ) {
        let Ok(lease) = runtime.lease() else { return };
        let Ok(list) = self.roster.reload(&lease).await else {
            return;
        };
        let active = session.active_scope();
        if active.is_some_and(|scope| scope.account().account_id_hex == account_id_hex) {
            self.finish(session, &list).await;
        } else {
            (self.notify)(Notice::Accounts(list));
        }
    }

    /// Reads the list, and goes on from it. Call it while a `change` is held.
    pub async fn reconsider(
        &self,
        lease: &RuntimeLease<OpenRuntime>,
        session: &SessionState,
    ) -> Result<AccountNext, OpenError> {
        let list = self.roster.reload(lease).await?;
        Ok(self.finish(session, &list).await)
    }

    /// Leaves an account, then does what signs it out in MDK, and goes on from there. Call it while a `change` is held.
    pub async fn exit<T>(
        &self,
        lease: &RuntimeLease<OpenRuntime>,
        session: &SessionState,
        account: &AccountItem,
        signing_out: impl Future<Output = Result<T, CommandError>>,
    ) -> Result<(T, AccountNext), OpenError> {
        let left = session.leave(&account.account_id_hex).await;
        match signing_out.await {
            Ok(done) => {
                let change = Change::SignedOut(account.account_id_hex.clone());
                let list = self.roster.settle(lease, change).await;
                Ok((done, self.finish(session, &list).await))
            }
            Err(error) => {
                // MDK may have signed it out before it failed.
                match self.roster.reload(lease).await {
                    Ok(list) if !list.is_signed_in(&account.account_id_hex) => {
                        self.finish(session, &list).await;
                    }
                    _ => self.come_back(session, left, account.scope_account()).await,
                }
                Err(error.into())
            }
        }
    }

    /// Brings a new account online, and makes it the active one. A start that fails leaves the active account as it was.
    pub async fn enter(
        &self,
        lease: &RuntimeLease<OpenRuntime>,
        session: &SessionState,
        request: SwitchRequest,
        account_id_hex: &str,
    ) -> Result<SignedInAccount, OpenError> {
        let started = lease.runtime.start().await;
        let list = self.roster.reload(lease).await?;
        (self.notify)(Notice::Accounts(list.clone()));
        started?;
        let account = list
            .accounts
            .into_iter()
            .find(|account| account.account_id_hex == account_id_hex)
            .ok_or_else(|| CommandError::UnknownAccount {
                account_ref: account_id_hex.to_owned(),
            })?;
        let scope = match session.activate(request, account.scope_account()).await {
            Ok(scope) => {
                let scope = info(&scope);
                (self.notify)(Notice::Scope(Some(scope.clone())));
                Some(scope)
            }
            // The user asked for another switch meanwhile, which may have been to this account.
            Err(_) => session
                .active_scope()
                .filter(|scope| scope.account().account_id_hex == account.account_id_hex)
                .map(|scope| info(&scope)),
        };
        Ok(SignedInAccount { account, scope })
    }

    /// Goes on from a list in which an account may be signed out or gone. The active account may have changed while MDK
    /// worked, so what is active now decides: one that is signed in stands, and any other is left, even if the user or a
    /// new page activated it meanwhile. No other account is activated in its place: that is the front end's choice.
    async fn finish(&self, session: &SessionState, list: &AccountList) -> AccountNext {
        (self.notify)(Notice::Accounts(list.clone()));
        // Again only when another switch came in between.
        let next = loop {
            let active = session.active_scope();
            let active_id = active
                .as_ref()
                .map(|scope| scope.account().account_id_hex.as_str());
            match destination(active_id, &list.accounts) {
                AccountNext::Stay => return AccountNext::Stay,
                next => match active_id {
                    Some(id) if session.leave(id).await.is_none() => {}
                    _ => break next,
                },
            }
        };
        (self.notify)(Notice::Scope(None));
        next
    }

    /// The account stays after all: what showed it can open again, in a new scope.
    async fn come_back(
        &self,
        session: &SessionState,
        left: Option<SwitchRequest>,
        account: ScopeAccount,
    ) {
        if let Some(request) = left
            && let Ok(scope) = session.activate(request, account).await
        {
            (self.notify)(Notice::Scope(Some(info(&scope))));
        }
    }
}

/// MDK's local removal: the account's folder, its secrets and its relay sessions, and nothing on the network. One that is
/// gone already is no failure.
async fn remove_here(open: &OpenRuntime, account: &AccountItem) -> Result<(), CommandError> {
    let accounts = open.runtime.accounts();
    match accounts
        .remove_account(&account.label)
        .await
        .map_err(CommandError::from)
    {
        Ok(()) | Err(CommandError::UnknownAccount { .. }) => Ok(()),
        Err(error) => Err(error),
    }
}

/// The storage folder's files but its lock, then the notification choices beside it. Call it while no runtime is open.
fn erase_files(app_data: &Path) -> io::Result<()> {
    storage_root::erase_closed(&app_data.join(storage_root::MARMOT_DIRECTORY))?;
    // The choice of link previews too, as White Noise's `LinkPreviewPreference.reset`, the names given to others, what
    // was deleted for oneself and what is known of the backups.
    for file in [
        notify::FILE_NAME,
        crate::link_previews::SETTINGS_FILE,
        crate::people::nicknames::FILE_NAME,
        crate::conversation::hidden::FILE_NAME,
        crate::backup::FILE_NAME,
    ] {
        match fs::remove_file(app_data.join(file)) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
    }
    // The files pictures were cut from: with no account left, none took them along.
    crate::people::originals::OriginalPictures::in_folder(app_data).clear()
}

fn info(scope: &AccountScope) -> AccountScopeInfo {
    AccountScopeInfo::from(scope)
}

/// The accounts that are signed in, as they are now.
pub async fn signed_in(open: &OpenRuntime) -> Result<Vec<AccountItem>, CommandError> {
    let mut accounts = roster::read(open).await?;
    accounts.retain(|account| !account.signed_out);
    Ok(accounts)
}

/// The labels of every account here, signed in or not.
pub async fn all(open: &OpenRuntime) -> Result<Vec<String>, CommandError> {
    let accounts = roster::read(open).await?;
    Ok(accounts.into_iter().map(|account| account.label).collect())
}

/// The account with that label, hex id or `npub`, as it is now.
pub async fn resolve(open: &OpenRuntime, account_ref: &str) -> Result<AccountItem, CommandError> {
    find(roster::read(open).await?, account_ref)
}

/// The account with that label, hex id or `npub`. MDK's own calls know an account by its label only, unless that is its
/// id.
fn find(accounts: Vec<AccountItem>, account_ref: &str) -> Result<AccountItem, CommandError> {
    let id = marmot_app::account_id_hex_from_ref(account_ref).ok();
    accounts
        .into_iter()
        .find(|account| {
            account.label == account_ref || Some(&account.account_id_hex) == id.as_ref()
        })
        .ok_or_else(|| CommandError::UnknownAccount {
            account_ref: account_ref.to_owned(),
        })
}

/// A private key, and nothing else: MDK would take a public key as an account that cannot send.
pub fn private_key(text: Zeroizing<String>) -> Result<Zeroizing<String>, CommandError> {
    let trimmed = Zeroizing::new(text.trim().to_owned());
    let is_private = trimmed
        .get(..5)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("nsec1"));
    if is_private {
        Ok(trimmed)
    } else {
        Err(CommandError::InvalidIdentity {
            details: "not a private key".to_owned(),
        })
    }
}

/// A new account's relay lists: the NIP-65 list adds general-purpose relays, the inbox list does not.
pub fn setup_request(
    open: &OpenRuntime,
    import_nsec: Option<Zeroizing<String>>,
) -> AccountSetupRequest {
    AccountSetupRequest {
        identity: None,
        import_nsec,
        default_relays: endpoints(&deployment::account_relays(&open.relays)),
        bootstrap_relays: endpoints(&open.relays),
        inbox_relays: endpoints(&open.relays),
        discovery_relays: open.app.discovery_indexer_relays(),
        publish_missing_relay_lists: true,
        publish_initial_key_package: true,
    }
}

/// How far an account's setup is.
pub async fn setup_readiness(
    open: &OpenRuntime,
    account_ref: String,
) -> Result<AccountSetupReadiness, CommandError> {
    let account = find(roster::read(open).await?, &account_ref)?;
    let runtime = open.runtime.clone();
    blocking(move || Ok(runtime.account_setup_readiness(&account.label)?.into())).await
}

/// Starts MDK again when the account's setup is still `localReady` or `publishing`: its start resumes journaled setup
/// after its bounded tries have stopped. Creating the identity again could make a second account if setup has just
/// finished. True when it started MDK. As `waitForIdentityProfileSetup` in whitenoise-ios Core/AppState.swift.
pub async fn resume_setup(open: &OpenRuntime, account_ref: String) -> Result<bool, CommandError> {
    let readiness = setup_readiness(open, account_ref).await?;
    if !matches!(
        readiness,
        AccountSetupReadiness::LocalReady | AccountSetupReadiness::Publishing
    ) {
        return Ok(false);
    }
    open.runtime.start().await?;
    Ok(true)
}

/// The raw private key. MDK logs that it was revealed, and marks the key as handled insecurely for good.
pub async fn reveal_nsec(
    open: &OpenRuntime,
    account_ref: String,
) -> Result<SecretText, CommandError> {
    let account = find(roster::read(open).await?, &account_ref)?;
    let runtime = open.runtime.clone();
    blocking(move || {
        let nsec = runtime.reveal_nsec(&account.label, REVEAL_CALLER)?;
        Ok(SecretText::new(nsec.to_string()))
    })
    .await
}

/// The shortest password a protected copy of a key takes, in characters as a reader counts them (the design's
/// `m-key-export`; White Noise asks for none).
pub const KEY_PASSWORD_MINIMUM: u32 = 12;

/// The private key encrypted with a password (NIP-49).
pub async fn export_encrypted_secret_key(
    open: &OpenRuntime,
    account_ref: String,
    passphrase: Zeroizing<String>,
) -> Result<SecretText, CommandError> {
    // An empty one is MDK's to refuse, with its own answer.
    let characters = passphrase
        .graphemes(true)
        .take(KEY_PASSWORD_MINIMUM as usize);
    if !passphrase.is_empty() && characters.count() < KEY_PASSWORD_MINIMUM as usize {
        return Err(CommandError::PassphraseTooShort {
            minimum: KEY_PASSWORD_MINIMUM,
        });
    }
    let account = find(roster::read(open).await?, &account_ref)?;
    let runtime = open.runtime.clone();
    blocking(move || {
        Ok(SecretText::new(runtime.export_encrypted_secret_key(
            &account.label,
            passphrase.as_str(),
            EXPORT_CALLER,
        )?))
    })
    .await
}

/// MDK's synchronous calls read the database.
pub async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, CommandError> + Send + 'static,
) -> Result<T, CommandError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|_| CommandError::Runtime {
            details: "a read of the accounts stopped".to_owned(),
        })?
}

/// For tests: this crate's, and with the feature `test-support` the app's.
#[cfg(any(test, feature = "test-support"))]
pub mod testing {
    /// One runtime at a time in a process, for plain `cargo test`: runtimes in one process hold each other up, and then MDK's own
    /// time limits can run out on a busy machine. With `cargo nextest` every test is its own process and nobody waits.
    /// Measurements: docs/development.md.
    pub static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
}

/// A development build's secrets in files, under the accounts.
#[cfg(test)]
mod keychain_tests;
#[cfg(test)]
mod tests;
