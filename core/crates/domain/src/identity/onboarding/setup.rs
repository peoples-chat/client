// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupModel.swift and
// whitenoise-mac/whitenoise-mac/Features/Onboarding/OnboardingCoordinator.swift (settledSnapshot)
//! One account's setup as its screens drive it. MDK keeps the progress; here is what was last heard of it, the snapshot
//! a running command started from, one command at a time with the checks run again after it, and what failed. The
//! screens follow it (`SetupView`) and send it commands. Whether the updates reach a screen is the screen's to say.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use serde::{Deserialize, Serialize};
use specta::Type;
use tokio::sync::watch;

use super::{
    plans,
    types::{OnboardingSnapshot, OnboardingStatus, OnboardingStep},
};
use crate::{
    accounts::{AccountNext, UserProfile},
    error::CommandError,
    ipc::{U64Text, redact},
    subscriptions::{OpenError, Received, SubscriptionSource},
};

/// What a screen asks of the setup.
#[derive(Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SetupCommand {
    Advance,
    Retry {
        step: OnboardingStep,
    },
    Skip {
        step: OnboardingStep,
    },
    UseDefaults {
        step: OnboardingStep,
    },
    /// The revision and the epoch are those of the snapshot the user saw.
    Acknowledge {
        revision: U64Text,
        recovery_epoch: Option<String>,
    },
    Approve {
        revision: U64Text,
        recovery_epoch: Option<String>,
        accepts_inconclusive_check: bool,
    },
    CancelRepair,
    SearchDefaults,
    /// On these relays only.
    Search {
        relays: Vec<String>,
    },
    /// This and the next only propose: the proposal is reviewed and approved.
    SuggestRepair {
        step: OnboardingStep,
    },
    ProposeRelays {
        step: OnboardingStep,
        reads: Vec<String>,
        writes: Vec<String>,
    },
    SaveProfile {
        profile: UserProfile,
    },
}
redact!(SetupCommand);

/// What runs: a command, or the cancellation of the sign-in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SetupRunning {
    Advance,
    Retry,
    Skip,
    UseDefaults,
    Acknowledge,
    Approve,
    CancelRepair,
    SearchDefaults,
    Search,
    SuggestRepair,
    ProposeRelays,
    SaveProfile,
    Cancel,
}

impl SetupRunning {
    /// As the log names it.
    pub fn name(self) -> &'static str {
        match self {
            Self::Advance => "advance",
            Self::Retry => "retry",
            Self::Skip => "skip",
            Self::UseDefaults => "useDefaults",
            Self::Acknowledge => "acknowledge",
            Self::Approve => "approve",
            Self::CancelRepair => "cancelRepair",
            Self::SearchDefaults => "searchDefaults",
            Self::Search => "search",
            Self::SuggestRepair => "suggestRepair",
            Self::ProposeRelays => "proposeRelays",
            Self::SaveProfile => "saveProfile",
            Self::Cancel => "cancel",
        }
    }
}

impl SetupCommand {
    pub fn running(&self) -> SetupRunning {
        match self {
            Self::Advance => SetupRunning::Advance,
            Self::Retry { .. } => SetupRunning::Retry,
            Self::Skip { .. } => SetupRunning::Skip,
            Self::UseDefaults { .. } => SetupRunning::UseDefaults,
            Self::Acknowledge { .. } => SetupRunning::Acknowledge,
            Self::Approve { .. } => SetupRunning::Approve,
            Self::CancelRepair => SetupRunning::CancelRepair,
            Self::SearchDefaults => SetupRunning::SearchDefaults,
            Self::Search { .. } => SetupRunning::Search,
            Self::SuggestRepair { .. } => SetupRunning::SuggestRepair,
            Self::ProposeRelays { .. } => SetupRunning::ProposeRelays,
            Self::SaveProfile { .. } => SetupRunning::SaveProfile,
        }
    }
}

/// What a command failed with.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SetupFailure {
    /// The setup no longer offers what was asked: show the latest snapshot.
    SettingsChanged,
    Operation,
    /// The sign-in could not be cancelled, and its scope was closed for it: only cancelling again, or a new connection,
    /// goes on.
    CloseSignIn,
    /// Every relay refused what was published for its size. The same again fails again.
    TooLarge,
}

pub fn failure_of(error: &OpenError) -> SetupFailure {
    match error {
        OpenError::Command(CommandError::OnboardingActionUnavailable) => {
            SetupFailure::SettingsChanged
        }
        OpenError::Command(CommandError::EventTooLarge { .. }) => SetupFailure::TooLarge,
        _ => SetupFailure::Operation,
    }
}

/// The setup as its screens show it.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetupView {
    /// Counts the changes: an older view changes nothing.
    pub version: U64Text,
    /// The latest. The checklist follows it, also while a command runs.
    pub snapshot: OnboardingSnapshot,
    /// The one the running command started from. A step's screen stays on it: what MDK passes through meanwhile looks
    /// like failures.
    pub settled: OnboardingSnapshot,
    pub running: Option<SetupRunning>,
    /// A screen follows it.
    pub connected: bool,
    pub cancelled: bool,
    pub failure: Option<SetupFailure>,
    /// Something waits for the person rather than for MDK: a failure, the cancelled sign-in, a step to review, or checks
    /// that stopped. A step the person is reviewing is the screen's to add.
    pub waits_for_person: bool,
    /// Nothing runs and nothing failed, and the setup is ready for good: the chats can be opened.
    pub can_finish: bool,
    /// The step that waits for the person, once nothing runs: the first unfinished one.
    pub review: Option<OnboardingStep>,
    /// The checks stopped before a step that still waits or is being checked, with nothing running or failed.
    pub needs_check_again: bool,
}
redact!(SetupView);

/// What a command to the setup came to.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetupSent {
    /// It was taken, and done without a failure, while the same screen followed the setup.
    pub done: bool,
    pub view: SetupView,
}
redact!(SetupSent);

/// What cancelling the sign-in came to.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetupCancelled {
    /// Where the app goes now; none when it was not cancelled.
    pub next: Option<AccountNext>,
    pub view: SetupView,
}
redact!(SetupCancelled);

pub fn is_durably_ready(snapshot: &OnboardingSnapshot) -> bool {
    snapshot.ready && !snapshot.cancellation_pending
}

struct Machine {
    snapshot: OnboardingSnapshot,
    settled: OnboardingSnapshot,
    running: Option<SetupRunning>,
    connected: bool,
    cancelled: bool,
    failure: Option<SetupFailure>,
    /// Whether devices can be linked after the setup: then the notice about this device is acknowledged by itself.
    links_devices: bool,
    /// Changes with every connection: what a command of an earlier one led to changes nothing any more.
    session: u64,
    version: u64,
}

impl Machine {
    fn waits_for_person(&self) -> bool {
        if self.failure.is_some() || self.cancelled {
            return true;
        }
        let snapshot = &self.snapshot;
        if !self.connected
            || self.running.is_some()
            || snapshot.ready
            || snapshot.cancellation_pending
        {
            return false;
        }
        // A step that is not done, with nothing running: one to review, or checks that stopped.
        snapshot.steps.iter().any(|step| {
            !matches!(
                step.status,
                OnboardingStatus::Passed | OnboardingStatus::Skipped
            )
        })
    }

    fn view(&self) -> SetupView {
        SetupView {
            version: U64Text(self.version),
            snapshot: self.snapshot.clone(),
            settled: self.settled.clone(),
            running: self.running,
            connected: self.connected,
            cancelled: self.cancelled,
            failure: self.failure,
            waits_for_person: self.waits_for_person(),
            can_finish: self.running.is_none()
                && !self.cancelled
                && self.connected
                && self.failure.is_none()
                && is_durably_ready(&self.snapshot),
            review: plans::step_to_review(&self.snapshot, self.running.is_some(), self.connected),
            needs_check_again: self.connected
                && self.running.is_none()
                && self.failure.is_none()
                && !self.cancelled
                && plans::checks_stopped(&self.snapshot),
        }
    }

    /// Not what is older, or from another recovery: an answer can be older than what came meanwhile.
    fn is_current(&self, next: &OnboardingSnapshot) -> bool {
        next.account_id_hex == self.snapshot.account_id_hex
            && next.recovery_epoch == self.snapshot.recovery_epoch
            && next.revision.0 >= self.snapshot.revision.0
    }

    /// No screen follows it any more, and what ran for the last one is not waited for.
    fn leave(&mut self) {
        self.session += 1;
        self.connected = false;
        self.running = None;
    }
}

/// What a new connection does by itself.
#[derive(Debug, PartialEq, Eq)]
pub enum Connected {
    /// The setup is ready, or the sign-in is being cancelled: the screen cancels it again, and learns where the app goes.
    Nothing,
    /// The checks, as far as they go without the person.
    Advance,
}

/// One account's setup.
pub struct AccountSetup {
    account_id_hex: String,
    machine: Mutex<Machine>,
    changes: watch::Sender<SetupView>,
    /// One command at a time reaches MDK, also across connections: a new one waits for what was sent before.
    operation: tokio::sync::Mutex<()>,
}

impl AccountSetup {
    fn new(snapshot: OnboardingSnapshot) -> Self {
        let machine = Machine {
            settled: snapshot.clone(),
            snapshot,
            running: None,
            connected: false,
            cancelled: false,
            failure: None,
            links_devices: false,
            session: 0,
            version: 0,
        };
        let (changes, _) = watch::channel(machine.view());
        Self {
            account_id_hex: machine.snapshot.account_id_hex.clone(),
            machine: Mutex::new(machine),
            changes,
            operation: tokio::sync::Mutex::new(()),
        }
    }

    pub fn account_id_hex(&self) -> &str {
        &self.account_id_hex
    }

    fn machine(&self) -> MutexGuard<'_, Machine> {
        self.machine.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Changes the machine, and tells those who follow it.
    fn change<T>(&self, change: impl FnOnce(&mut Machine) -> T) -> T {
        let mut machine = self.machine();
        let answer = change(&mut machine);
        if machine.running.is_none() {
            machine.settled = machine.snapshot.clone();
        }
        machine.version += 1;
        self.changes.send_replace(machine.view());
        answer
    }

    pub fn view(&self) -> SetupView {
        self.machine().view()
    }

    /// The view now, and its changes from now on.
    pub fn follow(&self) -> (SetupView, watch::Receiver<SetupView>) {
        let changes = self.changes.subscribe();
        let view = changes.borrow().clone();
        (view, changes)
    }

    pub fn links_devices(&self) -> bool {
        self.machine().links_devices
    }

    pub fn apply(&self, next: OnboardingSnapshot) {
        self.change(|machine| {
            if machine.is_current(&next) {
                machine.snapshot = next;
            }
        });
    }

    /// A screen follows it now, from `snapshot` on: a new session. A sign-in that was cancelled, or a setup that was
    /// reset, begins again. What goes on by itself is said.
    pub fn connected(&self, snapshot: OnboardingSnapshot, links_devices: bool) -> (u64, Connected) {
        self.change(|machine| {
            machine.leave();
            machine.links_devices = links_devices;
            machine.cancelled = false;
            machine.failure = None;
            if snapshot.recovery_epoch != machine.snapshot.recovery_epoch
                || machine.is_current(&snapshot)
            {
                machine.snapshot = snapshot;
            }
            machine.connected = true;
            let next = if machine.snapshot.ready || machine.snapshot.cancellation_pending {
                Connected::Nothing
            } else {
                // Connected and checking at once: in between, nothing waits for the person.
                machine.running = Some(SetupRunning::Advance);
                Connected::Advance
            };
            (machine.session, next)
        })
    }

    /// The screen of `session` does not follow it any more.
    pub fn suspended(&self, session: u64) {
        self.change(|machine| {
            if machine.session == session {
                machine.leave();
            }
        });
    }

    /// Takes `command` when nothing runs and a screen follows the setup: the session it runs in.
    pub fn take(&self, command: SetupRunning) -> Option<u64> {
        self.change(|machine| {
            let takes = machine.running.is_none() && machine.connected && !machine.cancelled;
            takes.then(|| {
                machine.running = Some(command);
                machine.failure = None;
                machine.session
            })
        })
    }

    /// What MDK answered a command of `session`. False when another session began meanwhile.
    pub fn answered(&self, session: u64, next: OnboardingSnapshot) -> bool {
        self.change(|machine| {
            let own = machine.session == session;
            if own && machine.is_current(&next) {
                machine.snapshot = next;
            }
            own
        })
    }

    /// After a command the checks run again, unless the setup is ready or being cancelled. Whether they do: a screen
    /// then shows what the command led to.
    pub fn advancing(&self, session: u64) -> bool {
        self.change(|machine| {
            let goes_on = machine.session == session
                && !machine.snapshot.ready
                && !machine.snapshot.cancellation_pending;
            if goes_on {
                machine.running = Some(SetupRunning::Advance);
                machine.settled = machine.snapshot.clone();
            }
            goes_on
        })
    }

    pub fn finished(&self, session: u64, failure: Option<SetupFailure>) {
        self.change(|machine| {
            if machine.session == session {
                machine.running = None;
                machine.failure = failure;
            }
        });
    }

    /// Whether a command of `session` was done without a failure.
    pub fn done(&self, session: u64) -> bool {
        let machine = self.machine();
        machine.session == session && machine.failure.is_none()
    }

    /// Cancelling begins, unless something runs or it is over: the session it runs in.
    pub fn cancelling(&self) -> Option<u64> {
        self.change(|machine| {
            let takes = machine.running.is_none() && !machine.cancelled;
            takes.then(|| {
                machine.running = Some(SetupRunning::Cancel);
                machine.failure = None;
                machine.session
            })
        })
    }

    /// The cancellation of the sign-in that `session` began with `cancelling` ended. Its scope was closed
    /// for it either way: only the cancellation, or a new connection, goes on.
    pub fn cancel_ended(&self, session: u64, cancelled: bool) {
        self.change(|machine| {
            if cancelled {
                machine.leave();
                machine.cancelled = true;
            } else if machine.session == session {
                machine.leave();
                machine.failure = Some(SetupFailure::CloseSignIn);
            }
        });
    }

    pub async fn one_at_a_time(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.operation.lock().await
    }
}

/// The setups that screens followed while the app runs, by account.
#[derive(Default)]
pub struct AccountSetups(Mutex<HashMap<String, Arc<AccountSetup>>>);

impl AccountSetups {
    fn all(&self) -> MutexGuard<'_, HashMap<String, Arc<AccountSetup>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The account's setup, begun with `snapshot` the first time.
    pub fn of(&self, snapshot: &OnboardingSnapshot) -> Arc<AccountSetup> {
        let id = snapshot.account_id_hex.to_ascii_lowercase();
        Arc::clone(
            self.all()
                .entry(id)
                .or_insert_with(|| Arc::new(AccountSetup::new(snapshot.clone()))),
        )
    }

    pub fn find(&self, account_id_hex: &str) -> Option<Arc<AccountSetup>> {
        self.all()
            .get(&account_id_hex.to_ascii_lowercase())
            .cloned()
    }
}

/// The setup as a subscription's source: MDK's snapshots go into it, and each change comes out. Dropping it leaves the
/// session.
pub struct SetupSource<S> {
    pub native: S,
    pub setup: Arc<AccountSetup>,
    pub changes: watch::Receiver<SetupView>,
    pub session: u64,
}

impl<S> SubscriptionSource for SetupSource<S>
where
    S: SubscriptionSource,
    S::Item: Into<OnboardingSnapshot>,
{
    type Item = SetupView;
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<SetupView> {
        loop {
            tokio::select! {
                biased;
                changed = self.changes.changed() => {
                    return match changed {
                        Ok(()) => Received::Item(self.changes.borrow_and_update().clone()),
                        Err(_) => Received::Ended(None),
                    };
                }
                received = self.native.recv() => match received {
                    Received::Item(snapshot) => self.setup.apply(snapshot.into()),
                    Received::Failed(error) => return Received::Failed(error),
                    Received::Ended(why) => return Received::Ended(why),
                },
            }
        }
    }
}

impl<S> Drop for SetupSource<S> {
    fn drop(&mut self) {
        self.setup.suspended(self.session);
    }
}

#[cfg(test)]
#[path = "setup_tests.rs"]
mod tests;
