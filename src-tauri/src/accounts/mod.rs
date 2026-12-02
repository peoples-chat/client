// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Core/WorkspaceState+Account.swift, AccountExit.swift and
// LoginIdentityDraft.swift, whitenoise-ios/whitenoise-ios/Settings/WipeReport.swift (removedLocalAccount), and MDK
// v0.19.0's crates/marmot-uniffi/src/commands/account.rs
//! Accounts: listing, creating, signing in and out, removing, exporting keys. See docs/accounts.md.

mod attention;
mod roster;
mod types;

pub use attention::{
    AccountAttention, AccountAttentionEntry, AccountAttentionState, AccountAttentionUnavailable,
    AttentionProjection,
};
pub use types::*;

use std::{future::Future, sync::Arc};

use marmot_app::{AccountSetupRequest, SignOutOptions};
use tauri::{AppHandle, Manager};
use tauri_specta::Event;
use zeroize::Zeroizing;

use self::roster::{AccountRoster, Change};
use crate::{
    commands::subscriptions::AccountScopeInfo,
    error::CommandError,
    ids::endpoints,
    runtime::{AppRuntime, OpenRuntime, RuntimeLease, deployment},
    scope::{AccountScope, ScopeAccount, SessionState, SwitchRequest},
    subscriptions::OpenError,
};

/// Named in MDK's audit log when a key leaves it.
const REVEAL_CALLER: &str = "peoples_chat::accounts::reveal_nsec";
const EXPORT_CALLER: &str = "peoples_chat::accounts::export_encrypted_secret_key";

/// What the front end is told without having asked.
pub(crate) enum Notice {
    Accounts(AccountList),
    Scope(Option<AccountScopeInfo>),
}

type Notify = Arc<dyn Fn(Notice) + Send + Sync>;

/// The accounts area's state.
pub struct Accounts {
    roster: AccountRoster,
    attention: AttentionProjection,
    notify: Notify,
}

/// Puts the area's state in the app's hands.
pub(crate) fn launch(app: &AppHandle) {
    let handle = app.clone();
    app.manage(Accounts::new(Arc::new(move |notice| {
        // The only failure is a window that is closing, which needs no event.
        let _ = match notice {
            Notice::Accounts(list) => AccountsChanged { list }.emit(&handle),
            Notice::Scope(scope) => AccountScopeChanged { scope }.emit(&handle),
        };
    })));
}

/// Where a change of accounts leaves the app.
#[derive(Debug, PartialEq, Eq)]
enum Destination<'a> {
    Stay,
    Only(&'a AccountItem),
    Choose,
    Onboarding,
}

/// `active` is the active account's id. A chooser with a single row is no choice, so the only account is moved into. With
/// none signed in there is nothing to show but onboarding, even if accounts that were signed out are kept here.
fn destination<'a>(active: Option<&str>, accounts: &'a [AccountItem]) -> Destination<'a> {
    let signed_in: Vec<&AccountItem> = accounts
        .iter()
        .filter(|account| !account.signed_out)
        .collect();
    match signed_in.as_slice() {
        [] => Destination::Onboarding,
        all if all
            .iter()
            .any(|account| Some(account.account_id_hex.as_str()) == active) =>
        {
            Destination::Stay
        }
        [only] => Destination::Only(only),
        _ => Destination::Choose,
    }
}

/// The account the app starts with: the one it was left with, or the first that is signed in.
fn account_to_restore<'a>(
    preferred: Option<&str>,
    accounts: &'a [AccountItem],
) -> Option<&'a AccountItem> {
    let mut signed_in = accounts.iter().filter(|account| !account.signed_out);
    let first = signed_in.clone().next();
    signed_in
        .find(|account| Some(account.account_id_hex.as_str()) == preferred)
        .or(first)
}

impl Accounts {
    pub(crate) fn new(notify: Notify) -> Self {
        Self {
            roster: AccountRoster::default(),
            attention: AttentionProjection::default(),
            notify,
        }
    }

    pub(crate) fn attention(&self) -> AttentionProjection {
        self.attention.clone()
    }

    /// The accounts. An active account that is not signed in is left: another device unlinked it while nobody heard of
    /// it, or a switch to it was under way when it was signed out or removed.
    pub(crate) async fn list(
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

    pub(crate) async fn restore(
        &self,
        runtime: &AppRuntime,
        session: &SessionState,
        preferred: Option<&str>,
    ) -> Result<RestoredAccount, OpenError> {
        let request = session.request();
        let lease = runtime.lease_for_user().await?;
        let list = self.roster.reload(&lease).await?;
        let active = session.active_scope();
        let preferred = active
            .as_ref()
            .map(|scope| scope.account().account_id_hex.as_str())
            .or(preferred);
        let next = match account_to_restore(preferred, &list.accounts) {
            Some(account) => {
                let scope = match session.activate(request, account.scope_account()).await {
                    Ok(scope) => scope,
                    // A change of accounts that ended meanwhile went on to another one. The page starts with that.
                    Err(error) => session
                        .active_scope()
                        .filter(|scope| list.is_signed_in(&scope.account().account_id_hex))
                        .ok_or(error)?,
                };
                AccountNext::Switched {
                    scope: info(&scope),
                }
            }
            None => {
                session.deactivate().await;
                AccountNext::Onboarding
            }
        };
        Ok(RestoredAccount { list, next })
    }

    /// Creates an identity and makes it the active account. MDK publishes it in the background.
    pub(crate) async fn create(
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

    /// Signs in with a private key, and makes its account the active one.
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
        self.enter(&lease, session, request, &created.account.account_id_hex)
            .await
    }

    /// The same for a setup an old version left incomplete, after the user agreed.
    pub(crate) async fn login_recovering(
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
        self.enter(&lease, session, request, &created.account.account_id_hex)
            .await
    }

    /// Signs an account in that was signed out on this device, and makes it the active one.
    pub(crate) async fn sign_in(
        &self,
        runtime: &AppRuntime,
        session: &SessionState,
        account_ref: &str,
    ) -> Result<SignedInAccount, OpenError> {
        let _change = self.roster.change().await;
        let request = session.request();
        let lease = runtime.lease_for_user().await?;
        let account = find(roster::read(&lease).await?, account_ref)?;
        let account = lease.runtime.sign_in_account(&account.label).await?;
        self.enter(&lease, session, request, &account.account_id_hex)
            .await
    }

    /// Signs an account out and keeps its data here.
    pub(crate) async fn sign_out(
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
        let change = Change::SignedOut(account.account_id_hex);
        let list = self.roster.settle(&lease, change).await;
        let next = self.finish(session, &list).await;
        Ok(SignedOutAccount { outcome, next })
    }

    /// Removes an account and its data from this device. A signed-in one first leaves its chats, or leaves that to the
    /// account's other devices. One the user signed out has nothing left to tell the network; one that was unlinked goes
    /// through MDK's wipe, as MDK asks.
    pub(crate) async fn remove(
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
        let change = Change::Removed(account.account_id_hex);
        let list = self.roster.settle(&lease, change).await;
        let next = self.finish(session, &list).await;
        Ok(RemovedAccount {
            removed,
            outcome,
            next,
        })
    }

    /// For another area's change of accounts: one at a time.
    pub(crate) async fn change(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.roster.change().await
    }

    /// Another area changed an account. A list that cannot be read is not told.
    pub(crate) async fn announce(&self, lease: &RuntimeLease<OpenRuntime>) {
        if let Ok(list) = self.roster.reload(lease).await {
            (self.notify)(Notice::Accounts(list));
        }
    }

    /// MDK says that another device unlinked this account, and has signed it out. While the runtime is not open nothing is
    /// done: the next `list` leaves it.
    pub(crate) async fn leave_unlinked(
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
    pub(crate) async fn reconsider(
        &self,
        lease: &RuntimeLease<OpenRuntime>,
        session: &SessionState,
    ) -> Result<AccountNext, OpenError> {
        let list = self.roster.reload(lease).await?;
        Ok(self.finish(session, &list).await)
    }

    /// Leaves an account, then does what signs it out in MDK, and goes on from there. Call it while a `change` is held.
    pub(crate) async fn exit<T>(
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
    pub(crate) async fn enter(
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
    /// new page activated it meanwhile.
    async fn finish(&self, session: &SessionState, list: &AccountList) -> AccountNext {
        (self.notify)(Notice::Accounts(list.clone()));
        // Again only when another switch came in between.
        let next = loop {
            let active = session.active_scope();
            let active_id = active
                .as_ref()
                .map(|scope| scope.account().account_id_hex.as_str());
            match destination(active_id, &list.accounts) {
                Destination::Stay => return AccountNext::Stay,
                // A switch that is still under way can have no other destination, so this supersedes it.
                Destination::Only(account) => {
                    let request = session.request();
                    if let Ok(scope) = session.activate(request, account.scope_account()).await {
                        break AccountNext::Switched {
                            scope: info(&scope),
                        };
                    }
                }
                Destination::Choose | Destination::Onboarding => match active_id {
                    Some(id) if session.leave(id).await.is_none() => {}
                    _ => break choice(list),
                },
            }
        };
        (self.notify)(Notice::Scope(match &next {
            AccountNext::Switched { scope } => Some(scope.clone()),
            _ => None,
        }));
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

fn choice(list: &AccountList) -> AccountNext {
    if list.accounts.iter().any(|account| !account.signed_out) {
        AccountNext::Choose
    } else {
        AccountNext::Onboarding
    }
}

fn info(scope: &AccountScope) -> AccountScopeInfo {
    AccountScopeInfo::from(scope)
}

/// The accounts that are signed in, as they are now.
pub(crate) async fn signed_in(open: &OpenRuntime) -> Result<Vec<AccountItem>, CommandError> {
    let mut accounts = roster::read(open).await?;
    accounts.retain(|account| !account.signed_out);
    Ok(accounts)
}

/// The account with that label, hex id or `npub`, as it is now.
pub(crate) async fn resolve(
    open: &OpenRuntime,
    account_ref: &str,
) -> Result<AccountItem, CommandError> {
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
pub(crate) fn private_key(text: Zeroizing<String>) -> Result<Zeroizing<String>, CommandError> {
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
pub(crate) fn setup_request(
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
pub(crate) async fn setup_readiness(
    open: &OpenRuntime,
    account_ref: String,
) -> Result<AccountSetupReadiness, CommandError> {
    let account = find(roster::read(open).await?, &account_ref)?;
    let runtime = open.runtime.clone();
    blocking(move || Ok(runtime.account_setup_readiness(&account.label)?.into())).await
}

/// The raw private key. MDK logs that it was revealed, and marks the key as handled insecurely for good.
pub(crate) async fn reveal_nsec(
    open: &OpenRuntime,
    account_ref: String,
) -> Result<SecretText, CommandError> {
    let account = find(roster::read(open).await?, &account_ref)?;
    let runtime = open.runtime.clone();
    blocking(move || {
        let nsec = runtime.reveal_nsec(&account.label, REVEAL_CALLER)?;
        Ok(SecretText(nsec.to_string()))
    })
    .await
}

/// The private key encrypted with a password (NIP-49).
pub(crate) async fn export_encrypted_secret_key(
    open: &OpenRuntime,
    account_ref: String,
    passphrase: Zeroizing<String>,
) -> Result<SecretText, CommandError> {
    let account = find(roster::read(open).await?, &account_ref)?;
    let runtime = open.runtime.clone();
    blocking(move || {
        Ok(SecretText(runtime.export_encrypted_secret_key(
            &account.label,
            passphrase.as_str(),
            EXPORT_CALLER,
        )?))
    })
    .await
}

/// MDK's synchronous calls read the database.
pub(crate) async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, CommandError> + Send + 'static,
) -> Result<T, CommandError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|_| CommandError::Runtime {
            details: "a read of the accounts stopped".to_owned(),
        })?
}

#[cfg(test)]
pub(crate) mod tests;
