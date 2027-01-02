// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/RuntimeLifecycle.swift (bootstrap and resume) and
// whitenoise-ios/whitenoise-ios/Core/AccountStore.swift (refreshAccounts)
//! The root's work: following the runtime, reading the accounts, and what the user does.

use std::sync::Arc;

use tokio::sync::watch;

use super::{
    RETRY_DELAYS_MS, Root, RootAccount, RootCommand, RootPhase, RootSetup, RootSteps, State,
    keep_latest,
};
use crate::{
    accounts::AccountList,
    error::CommandError,
    identity::onboarding::AccountOnboardingState,
    runtime::{RuntimeError, RuntimeErrorCode, RuntimePhase, RuntimeState},
    session::settings::SettingsStore,
    subscriptions::OpenError,
};

/// What one read of the accounts found.
struct Read {
    list: AccountList,
    /// Those whose sign-up or setup is not finished.
    held: Vec<String>,
    /// The setup to show, when the one shown was not changed meanwhile.
    setup: Option<RootSetup>,
    setups: u64,
    /// The user's choices of an account before it: a read from before one does not undo it.
    selects: u64,
}

/// Only these are tried again; a runtime's code is its own.
fn is_transient(error: &OpenError) -> bool {
    match error {
        OpenError::Runtime(error) => matches!(
            error.code,
            RuntimeErrorCode::RuntimeBusy
                | RuntimeErrorCode::StorageBusy
                | RuntimeErrorCode::KeystoreUnavailable
        ),
        OpenError::Command(error) => matches!(
            error,
            CommandError::RuntimeBusy
                | CommandError::StorageBusy { .. }
                | CommandError::KeystoreUnavailable { .. }
        ),
        OpenError::Scope(_) => false,
    }
}

/// A setup that is removed, or not to be read any more: there is nothing to go on with.
fn is_gone(error: &OpenError) -> bool {
    matches!(error, OpenError::Command(error) if matches!(error.code(), "UnknownAccount" | "OnboardingActionUnavailable"))
}

fn drop_load(state: &mut State) {
    state.work += 1;
    state.generation = None;
}

impl Root {
    /// Begins once the page follows it, after it handed over what the web view kept: an earlier sign-up and the
    /// remembered account are the core's by then. False: it was open already.
    pub fn open<S: RootSteps + Clone>(
        self: &Arc<Self>,
        steps: S,
        mut states: watch::Receiver<RuntimeState>,
    ) -> bool {
        {
            let mut state = self.lock();
            if state.opened {
                return false;
            }
            state.opened = true;
            state.choice = self.store.session_choice();
        }
        let root = Arc::clone(self);
        tokio::spawn(async move {
            let now = *states.borrow_and_update();
            root.adopt(&steps, now);
            while states.changed().await.is_ok() {
                let next = *states.borrow_and_update();
                root.adopt(&steps, next);
            }
        });
        true
    }

    fn adopt<S: RootSteps + Clone>(self: &Arc<Self>, steps: &S, next: RuntimeState) {
        let mut state = self.lock();
        let before = state.runtime.replace(next.phase);
        match next.phase {
            RuntimePhase::Running => {
                // A failure waits for the user.
                if matches!(
                    state.phase,
                    RootPhase::Failed {
                        retrying: false,
                        ..
                    }
                ) || state.generation == Some(next.generation)
                {
                    return;
                }
                state.work += 1;
                state.generation = Some(next.generation);
                let work = state.work;
                drop(state);
                let (root, steps) = (Arc::clone(self), steps.clone());
                tokio::spawn(async move { root.load(&steps, work).await });
            }
            RuntimePhase::Failed => {
                drop(state);
                let error = next
                    .error
                    .unwrap_or(RuntimeError::new(RuntimeErrorCode::Runtime));
                self.fail(None, OpenError::Runtime(error));
            }
            RuntimePhase::Starting => {
                drop_load(&mut state);
                // Only a retry leaves the failed phase.
                let retried = matches!(
                    state.phase,
                    RootPhase::Failed {
                        retrying: false,
                        ..
                    }
                ) && before == Some(RuntimePhase::Failed);
                drop(state);
                if retried {
                    self.change(|state| {
                        if let RootPhase::Failed { retrying, .. } = &mut state.phase {
                            *retrying = true;
                        }
                    });
                }
            }
            // Closing for the background: the screens stay as they are, and the accounts are read again on the return.
            RuntimePhase::Suspending | RuntimePhase::Suspended | RuntimePhase::Closed => {
                drop_load(&mut state);
            }
        }
    }

    /// Fails the load `work`, or whatever runs when it is None.
    fn fail(&self, work: Option<u64>, error: OpenError) {
        if work.is_some_and(|work| self.lock().work != work) {
            return;
        }
        self.change(|state| {
            drop_load(state);
            state.phase = RootPhase::Failed {
                error,
                retrying: false,
            };
        });
    }

    /// The accounts of the runtime's start: tried again while they fail for a moment.
    async fn load<S: RootSteps>(&self, steps: &S, work: u64) {
        let current = || self.lock().work == work;
        let _reading = self.reading.lock().await;
        for attempt in 0.. {
            if !current() {
                return;
            }
            match self.read(steps).await {
                Ok(read) => {
                    if current() {
                        self.take(read, false);
                    }
                    return;
                }
                Err(error) => match RETRY_DELAYS_MS.get(attempt) {
                    Some(delay) if is_transient(&error) && current() => steps.sleep(*delay).await,
                    _ => return self.fail(Some(work), error),
                },
            }
        }
    }

    async fn read<S: RootSteps>(&self, steps: &S) -> Result<Read, OpenError> {
        let (setups, selects, shown) = {
            let state = self.lock();
            (state.setups, state.selects, state.setup.clone())
        };
        let list = steps.list_accounts().await?;
        let signing_up = steps.restore_sign_up().await?;
        let listed = steps.list_onboarding().await?;
        let setup = match shown {
            Some(shown) => {
                let id = shown.account_id_hex.clone();
                match steps.refresh_setup(&id).await {
                    Ok(false) if !steps.setup_cancelling(&id) => None,
                    Err(error) if is_gone(&error) && !steps.setup_cancelling(&id) => None,
                    // Any other failure says nothing about it.
                    _ => Some(shown),
                }
            }
            None => listed.iter().find_map(|listed| {
                let AccountOnboardingState::Unfinished { snapshot } = &listed.state else {
                    return None;
                };
                let item = list.accounts.iter().find(|item| {
                    item.account_id_hex == listed.account_id_hex && !item.signed_out
                })?;
                Some(RootSetup {
                    account_ref: item.label.clone(),
                    account_id_hex: listed.account_id_hex.clone(),
                    snapshot: (**snapshot).clone(),
                })
            }),
        };
        let held = listed
            .into_iter()
            .map(|listed| listed.account_id_hex)
            .chain(signing_up)
            .collect();
        Ok(Read {
            list,
            held,
            setup,
            setups,
            selects,
        })
    }

    /// `only_accounts`: during the start or a retry, whose load decides where they lead.
    fn take(&self, read: Read, only_accounts: bool) {
        let store = &self.store;
        self.change(|state| {
            keep_latest(state, &read.list);
            if state.setups == read.setups {
                state.setup = read.setup;
            }
            // One whose setup is finished is held back too, until the user opens the chats.
            let waiting = match &state.entering {
                Some(_) => None,
                None => state
                    .setup
                    .as_ref()
                    .map(|setup| setup.account_id_hex.clone()),
            };
            let held = |id: &str| {
                read.held.iter().any(|held| held.eq_ignore_ascii_case(id))
                    || waiting
                        .as_deref()
                        .is_some_and(|waiting| waiting.eq_ignore_ascii_case(id))
            };
            let accounts = read
                .list
                .accounts
                .iter()
                .filter(|item| !held(&item.account_id_hex))
                .map(RootAccount::from)
                .collect();
            if only_accounts {
                state.accounts = accounts;
            } else if state.selects != read.selects {
                // The user chose an account after it was read: the list from before does not undo that.
                let accounts = state.accounts.clone();
                adopt_accounts(state, store, accounts);
            } else {
                adopt_accounts(state, store, accounts);
            }
        });
    }

    /// Reads the accounts again after something changed them. It does not end the start or a failure, and an answer
    /// that came too late changes nothing.
    pub async fn refresh<S: RootSteps>(&self, steps: &S) -> Result<(), OpenError> {
        let work = self.lock().work;
        let _reading = self.reading.lock().await;
        let read = self.read(steps).await?;
        let (current, failed, entering) = {
            let state = self.lock();
            (
                state.work == work,
                matches!(
                    state.phase,
                    RootPhase::Failed {
                        retrying: false,
                        ..
                    }
                ),
                state.entering_app(),
            )
        };
        if current && !failed {
            self.take(read, entering);
        }
        Ok(())
    }

    /// The user's Retry. One at a time, and only of a failure.
    pub async fn retry<S: RootSteps + Clone>(self: &Arc<Self>, steps: &S) -> bool {
        let Ok(_one) = self.retrying.try_lock() else {
            return false;
        };
        let begun = self.change(|state| match &mut state.phase {
            RootPhase::Failed { retrying, .. } if !*retrying => {
                *retrying = true;
                true
            }
            _ => false,
        });
        if !begun {
            return false;
        }
        let answer = steps.start_runtime().await;
        // The runtime's own states can end the retry before the answer comes.
        if !matches!(self.lock().phase, RootPhase::Failed { retrying: true, .. }) {
            return true;
        }
        match answer {
            Ok(state) => self.adopt(steps, state),
            Err(error) => self.fail(None, error),
        }
        true
    }

    /// Only an account on this device that is signed in.
    pub fn select(&self, account_ref: &str) -> bool {
        let store = &self.store;
        self.change(|state| {
            let signed_in = state
                .accounts
                .iter()
                .any(|account| account.account_ref == account_ref && !account.signed_out);
            if signed_in {
                state.selects += 1;
                state.active = Some(account_ref.to_owned());
                Self::remember(state, store, Some(account_ref.to_owned()));
            }
            signed_in
        })
    }

    pub async fn choose_profile<S: RootSteps>(&self, steps: &S) {
        let store = &self.store;
        self.change(|state| {
            state.choice.choose_profile = true;
            state.selects += 1;
            state.active = None;
            Self::remember(state, store, None);
        });
        steps.deactivate_scope().await;
    }

    /// The account whose sign-up or setup finished here: read again, not held back, and active.
    pub async fn enter<S: RootSteps>(
        &self,
        steps: &S,
        account_id_hex: &str,
    ) -> Result<bool, OpenError> {
        self.change(|state| state.entering = Some(account_id_hex.to_owned()));
        let refreshed = self.refresh(steps).await;
        let account_ref = self
            .lock()
            .accounts
            .iter()
            .find(|account| account.account_id_hex.eq_ignore_ascii_case(account_id_hex))
            .map(|account| account.account_ref.clone());
        let done =
            refreshed.is_ok() && account_ref.is_some_and(|account_ref| self.select(&account_ref));
        self.change(|state| {
            state.entering = None;
            let shown = state
                .setup
                .as_ref()
                .is_some_and(|setup| setup.account_id_hex.eq_ignore_ascii_case(account_id_hex));
            if done && shown {
                state.setup = None;
                state.setups += 1;
            }
        });
        refreshed.map(|()| done)
    }

    pub fn close_setup<S: RootSteps>(&self, steps: &S) -> bool {
        let Some(id) = self
            .lock()
            .setup
            .as_ref()
            .map(|setup| setup.account_id_hex.clone())
        else {
            return false;
        };
        if !steps.setup_cancelled(&id) {
            return false;
        }
        self.change(|state| {
            state.setup = None;
            state.setups += 1;
        });
        true
    }

    pub async fn send<S: RootSteps + Clone>(
        self: &Arc<Self>,
        steps: &S,
        command: RootCommand,
    ) -> Result<bool, OpenError> {
        Ok(match command {
            RootCommand::Retry => self.retry(steps).await,
            RootCommand::Select { account_ref } => self.select(&account_ref),
            RootCommand::ChooseProfile => {
                self.choose_profile(steps).await;
                true
            }
            RootCommand::Refresh => {
                self.refresh(steps).await?;
                true
            }
            RootCommand::Enter { account_id_hex } => self.enter(steps, &account_id_hex).await?,
            RootCommand::CloseSetup => self.close_setup(steps),
        })
    }
}

/// Which account is active after a read: the one that was, else on the way in the remembered one, or the first
/// signed in unless the user is to choose. Later the user always chooses: they must not find themselves in another
/// identity than the one they were in.
fn adopt_accounts(state: &mut State, store: &SettingsStore, accounts: Vec<RootAccount>) {
    let entering = state.entering_app();
    let signed_in: Vec<&RootAccount> = accounts
        .iter()
        .filter(|account| !account.signed_out)
        .collect();
    let wanted = state.active.clone().or_else(|| {
        entering
            .then(|| state.choice.active_account_ref.clone())
            .flatten()
    });
    let kept = signed_in
        .iter()
        .find(|account| Some(&account.account_ref) == wanted.as_ref());
    let substitute = (entering && !state.choice.choose_profile)
        .then(|| signed_in.first())
        .flatten();
    let active = kept
        .or(substitute)
        .map(|account| account.account_ref.clone());
    state.phase = if signed_in.is_empty() {
        RootPhase::Onboarding
    } else {
        RootPhase::Ready
    };
    Root::remember(state, store, active.clone());
    state.active = active;
    state.accounts = accounts;
}
