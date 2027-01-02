// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/RootView.swift (RootPresentation),
// whitenoise-ios/whitenoise-ios/Core/RuntimeLifecycle.swift (bootstrap and resume, as the app's phases see them),
// whitenoise-ios/whitenoise-ios/Core/AccountStore.swift and whitenoise-mac/whitenoise-mac/Core/AccountExit.swift
// (leaveSignedOutAccount: the accounts the back end changed by itself)
//! Where the user is in the app as a whole: starting, not signed in, choosing a profile, in the chats, or failed; which
//! accounts can be opened, which one is active, and which account's setup is shown. The page opens it (`openRoot`),
//! follows it (`rootChanged`) and sends it what the user does (`sendRoot`).
//!
//! An account is not opened half made: one whose sign-up (identity/sign_up/) or setup (identity/onboarding/) is not
//! finished is held back, and so is one whose setup is finished until the user opens its chats (`Enter`).

mod profiles;
mod run;

use std::sync::{Mutex, MutexGuard, PoisonError};

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use specta::Type;
use tokio::sync::watch;

pub use self::profiles::{ProfileMark, RootProfile, RootProfiles};
use super::settings::{SessionChoice, SettingsStore};
use crate::{
    accounts::{AccountItem, AccountList},
    identity::onboarding::{AccountOnboarding, OnboardingSnapshot},
    ipc::{U64Text, redact},
    runtime::{RuntimePhase, RuntimeState},
    subscriptions::OpenError,
};

/// The pauses before the accounts are read again after a transient failure, in milliseconds.
pub const RETRY_DELAYS_MS: [u64; 6] = [100, 200, 400, 800, 1600, 3200];

/// Where the app is.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RootPhase {
    Bootstrapping,
    Onboarding,
    Ready,
    /// The failure stays on screen while a retry runs.
    Failed {
        error: OpenError,
        retrying: bool,
    },
}
redact!(RootPhase);

/// What the app shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RootPresentation {
    Bootstrap,
    Onboarding,
    ProfileSelection,
    Main,
    Failed,
}

/// An account that can be opened.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RootAccount {
    /// What commands name the account by.
    pub account_ref: String,
    pub account_id_hex: String,
    /// Its own name, or else its key shortened.
    pub display_name: String,
    /// The address the profile names for its picture. Only the core fetches from it.
    pub picture_url: Option<String>,
    pub signed_out: bool,
    /// Signed out because its private key is not on this device: only signing in with the key brings it back.
    pub key_missing: bool,
}
redact!(RootAccount);

impl From<&AccountItem> for RootAccount {
    fn from(item: &AccountItem) -> Self {
        Self {
            account_ref: item.label.clone(),
            account_id_hex: item.account_id_hex.clone(),
            display_name: shown_name(item),
            picture_url: item.picture_url.clone(),
            signed_out: item.signed_out,
            // An unlinked account is not brought back with its key.
            key_missing: item.signed_out && item.key_missing && !item.unlinked,
        }
    }
}

/// As the page names an account (`nameOf` in src/features/settings/account/rules.ts).
fn shown_name(item: &AccountItem) -> String {
    let own = item.display_name.as_deref().map(str::trim);
    match own.filter(|name| !name.is_empty()) {
        Some(name) => name.to_owned(),
        None => item.npub.as_deref().map(shortened).unwrap_or_default(),
    }
}

/// A long key with its middle left out: its first 8 characters and its last 6.
fn shortened(key: &str) -> String {
    let chars: Vec<char> = key.chars().collect();
    if chars.len() <= 8 + 6 + 3 {
        return key.to_owned();
    }
    let head: String = chars[..8].iter().collect();
    let tail: String = chars[chars.len() - 6..].iter().collect();
    format!("{head}…{tail}")
}

/// The account whose setup the sign-in shows.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RootSetup {
    pub account_ref: String,
    pub account_id_hex: String,
    /// As it was when the setup was chosen: the setup's own subscription follows it from there.
    pub snapshot: OnboardingSnapshot,
}
redact!(RootSetup);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RootView {
    pub version: U64Text,
    pub phase: RootPhase,
    pub presentation: RootPresentation,
    pub accounts: Vec<RootAccount>,
    pub active_account_ref: Option<String>,
    pub setup: Option<RootSetup>,
    /// What the settings show of the accounts: empty until they were read.
    pub profiles: RootProfiles,
}
redact!(RootView);

impl RootView {
    /// The active account's id in hex.
    pub fn active_account_id(&self) -> Option<&str> {
        let active = self.active_account_ref.as_deref()?;
        self.accounts
            .iter()
            .find(|account| account.account_ref == active)
            .map(|account| account.account_id_hex.as_str())
    }
}

/// The root changed. Told whether the runtime runs or not, so not a subscription: the page takes the view with the
/// highest version, of these and of `openRoot`'s answer.
#[derive(Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RootChanged {
    pub view: RootView,
}
redact!(RootChanged);

/// What the user does.
#[derive(Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RootCommand {
    /// Starts the runtime again after it, or the reading of the accounts, failed. One at a time.
    Retry,
    /// The one place that decides which account is active: the core never moves into another by itself
    /// (docs/accounts.md). Only an account on this device that is signed in.
    Select { account_ref: String },
    /// After signing out of the active account: the user chooses the next one, also after a restart. Whatever is
    /// active meanwhile, such as an account a notification opened during the sign-out, is closed with it.
    ChooseProfile,
    /// Reads the accounts again after something changed them. Its failure is the answer's; the screens stay.
    Refresh,
    /// Opens the chats of an account whose sign-up or setup finished here: it is not held back any more.
    Enter { account_id_hex: String },
    /// Leaves the setup's screen once it was cancelled.
    CloseSetup,
}
redact!(RootCommand);

#[derive(Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RootAnswer {
    /// False when there was nothing to do.
    pub done: bool,
    pub view: RootView,
}
redact!(RootAnswer);

/// What the root takes from the rest of the core. `CoreSteps` in api/root.rs, a script in the tests.
#[async_trait]
pub trait RootSteps: Send + Sync + 'static {
    async fn list_accounts(&self) -> Result<AccountList, OpenError>;
    /// Reads what an earlier run left of a sign-up, once, and answers the account it holds back.
    async fn restore_sign_up(&self) -> Result<Option<String>, OpenError>;
    async fn list_onboarding(&self) -> Result<Vec<AccountOnboarding>, OpenError>;
    /// Reads the setup again. False: it is gone.
    async fn refresh_setup(&self, account_id_hex: &str) -> Result<bool, OpenError>;
    /// Its cancellation runs.
    fn setup_cancelling(&self, account_id_hex: &str) -> bool;
    /// It was cancelled.
    fn setup_cancelled(&self, account_id_hex: &str) -> bool;
    async fn start_runtime(&self) -> Result<RuntimeState, OpenError>;
    async fn deactivate_scope(&self);
    /// Waits `delay_ms`.
    async fn sleep(&self, delay_ms: u64);
}

struct State {
    opened: bool,
    phase: RootPhase,
    accounts: Vec<RootAccount>,
    active: Option<String>,
    setup: Option<RootSetup>,
    /// Changes with each setup chosen or left, so a read that began before does not undo it.
    setups: u64,
    /// The account whose chats open now: it is not held back.
    entering: Option<String>,
    /// Counts the user's choices of an account.
    selects: u64,
    choice: SessionChoice,
    runtime: Option<RuntimePhase>,
    /// The start of the runtime whose accounts are loaded or being loaded.
    generation: Option<u32>,
    /// Every load has its own, and the runtime's stop or failure ends it: a late answer is dropped, a refresh's too.
    work: u64,
    /// The newest list the core told of.
    heard_revision: Option<u64>,
    /// The newest list read or told, all of it: the profiles are of it (`profiles.rs`).
    latest: Option<AccountList>,
    version: u64,
}

impl State {
    /// Whether the app is on its way in: a cold start or the user's Retry.
    fn entering_app(&self) -> bool {
        matches!(
            self.phase,
            RootPhase::Bootstrapping | RootPhase::Failed { .. }
        )
    }
}

pub struct Root {
    state: Mutex<State>,
    changes: watch::Sender<RootView>,
    store: SettingsStore,
    /// One read of the accounts at a time: a later one is the newer.
    reading: tokio::sync::Mutex<()>,
    /// One retry at a time.
    retrying: tokio::sync::Mutex<()>,
}

impl Root {
    pub fn new(store: SettingsStore) -> Self {
        let state = State {
            opened: false,
            phase: RootPhase::Bootstrapping,
            accounts: Vec::new(),
            active: None,
            setup: None,
            setups: 0,
            entering: None,
            selects: 0,
            choice: SessionChoice::default(),
            runtime: None,
            generation: None,
            work: 0,
            heard_revision: None,
            latest: None,
            version: 0,
        };
        let (changes, _) = watch::channel(view_of(&state));
        Self {
            state: Mutex::new(state),
            changes,
            store,
            reading: tokio::sync::Mutex::new(()),
            retrying: tokio::sync::Mutex::new(()),
        }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Changes the state and tells the followers.
    fn change<T>(&self, change: impl FnOnce(&mut State) -> T) -> T {
        let mut state = self.lock();
        let answer = change(&mut state);
        state.version += 1;
        let view = view_of(&state);
        drop(state);
        self.changes.send_replace(view);
        answer
    }

    pub fn view(&self) -> RootView {
        view_of(&self.lock())
    }

    pub fn follow(&self) -> (RootView, watch::Receiver<RootView>) {
        let changes = self.changes.subscribe();
        let view = changes.borrow().clone();
        (view, changes)
    }

    /// The choice kept for the next start. A core without a folder keeps it in memory only.
    fn remember(state: &mut State, store: &SettingsStore, account_ref: Option<String>) {
        if account_ref.is_some() {
            state.choice.choose_profile = false;
        }
        state.choice.active_account_ref = account_ref;
        let _ = store.set_session_choice(state.choice.clone());
    }

    /// Everything was erased: nothing is remembered.
    pub fn forget(&self) {
        self.change(|state| state.choice = SessionChoice::default());
    }

    /// The setup the sign-in began, with its snapshot: held back, and shown.
    pub fn setup_begun(
        &self,
        account_ref: String,
        account_id_hex: String,
        snapshot: OnboardingSnapshot,
    ) {
        self.change(|state| {
            state.setups += 1;
            state.setup = Some(RootSetup {
                account_ref,
                account_id_hex,
                snapshot,
            });
        });
    }

    /// The core told of a new list: an account gone, signed out or unlinked. Its list decides at once, as
    /// whitenoise-mac's `AccountExit.leaveSignedOutAccount` does: an active account that is not signed in any more is
    /// left for the choice of a profile, or for onboarding when none is signed in.
    ///
    /// Only what is gone or signed out is taken from it. An account that is new waits for the flow that adds it to read
    /// the accounts: until its setup is finished it is held back.
    pub fn accounts_changed(&self, list: &AccountList) {
        let mut state = self.lock();
        if !state.opened || state.entering_app() {
            return;
        }
        let revision = list.revision.0;
        if state.heard_revision.is_some_and(|heard| revision < heard) {
            return;
        }
        state.heard_revision = Some(revision);
        // A name or a picture changes nothing here but what the settings show.
        let latest = state.latest.as_ref() != Some(list);
        let accounts: Vec<RootAccount> = state
            .accounts
            .iter()
            .filter_map(|account| {
                let item = list.accounts.iter().find(|item| {
                    item.account_id_hex
                        .eq_ignore_ascii_case(&account.account_id_hex)
                })?;
                let mut account = account.clone();
                account.signed_out |= item.signed_out;
                Some(account)
            })
            .collect();
        if accounts == state.accounts {
            drop(state);
            if latest {
                self.change(|state| {
                    keep_latest(state, list);
                });
            }
            return;
        }
        drop(state);
        self.change(|state| {
            keep_latest(state, list);
            let signed_in = accounts.iter().any(|account| !account.signed_out);
            let keeps = accounts.iter().any(|account| {
                !account.signed_out && Some(&account.account_ref) == state.active.as_ref()
            });
            if !keeps && state.active.is_some() {
                state.active = None;
                Self::remember(state, &self.store, None);
            }
            state.accounts = accounts;
            state.phase = if signed_in {
                RootPhase::Ready
            } else {
                RootPhase::Onboarding
            };
        });
    }
}

fn view_of(state: &State) -> RootView {
    let presentation = match state.phase {
        RootPhase::Bootstrapping => RootPresentation::Bootstrap,
        RootPhase::Onboarding => RootPresentation::Onboarding,
        RootPhase::Ready if state.active.is_none() => RootPresentation::ProfileSelection,
        RootPhase::Ready => RootPresentation::Main,
        RootPhase::Failed { .. } => RootPresentation::Failed,
    };
    RootView {
        version: U64Text(state.version),
        phase: state.phase.clone(),
        presentation,
        accounts: state.accounts.clone(),
        active_account_ref: state.active.clone(),
        setup: state.setup.clone(),
        profiles: state
            .latest
            .as_ref()
            .map_or_else(RootProfiles::default, |list| {
                profiles::profiles_of(&list.accounts, state.active.as_deref())
            }),
    }
}

/// Keeps `list` when it is not older than the one kept. True when it changed what is kept.
fn keep_latest(state: &mut State, list: &AccountList) -> bool {
    let older = state
        .latest
        .as_ref()
        .is_some_and(|kept| list.revision.0 < kept.revision.0);
    if older || state.latest.as_ref() == Some(list) {
        return false;
    }
    state.latest = Some(list.clone());
    true
}

#[cfg(test)]
mod tests;
