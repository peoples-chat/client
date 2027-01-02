// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/CreateIdentityViewModel.swift,
// whitenoise-ios/whitenoise-ios/Onboarding/SignUpRecovery.swift and whitenoise-ios/whitenoise-ios/Core/AppState.swift
// (createIdentityForProfileSetup, waitForIdentityProfileSetup, removeUnfinishedSignUpAccount)
//! The sign-up (O-1): the form's name and photo, its submission as MDK's steps in order, and its journal, so that trying
//! again, also after a restart, never creates a second identity. The screen follows it (`SignUpView`) and sends it
//! commands; which account the app opens with, and when, is the screen's.

pub mod journal;
mod run;
pub mod steps;

#[cfg(test)]
mod journal_tests;
#[cfg(test)]
mod tests;

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};
use specta::Type;
use tokio::sync::watch;

use self::journal::{
    JournalError, JournalStore, ProfilePhoto, SignUpAccount, SignUpInvite, SignUpJournal,
    SignUpStage,
};
pub use self::steps::SignUpSteps;
use crate::{
    accounts::UserProfile,
    error::CommandError,
    ipc::{U64Text, redact},
    subscriptions::{OpenError, Received, SubscriptionSource},
};

/// How long after the last edit a submitted form is written.
pub const SAVE_DELAY: std::time::Duration = std::time::Duration::from_millis(350);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SignUpPhase {
    Editing,
    Creating,
    CreationFailed,
    FinishingSetup,
    SetupFailed,
    UploadingPhoto,
    SavingProfile,
    ProfileSaveFailed,
}

impl SignUpPhase {
    fn submitting(self) -> bool {
        matches!(
            self,
            Self::Creating | Self::FinishingSetup | Self::UploadingPhoto | Self::SavingProfile
        )
    }

    fn name(self) -> &'static str {
        match self {
            Self::Editing => "editing",
            Self::Creating => "creating",
            Self::CreationFailed => "creationFailed",
            Self::FinishingSetup => "finishingSetup",
            Self::SetupFailed => "setupFailed",
            Self::UploadingPhoto => "uploadingPhoto",
            Self::SavingProfile => "savingProfile",
            Self::ProfileSaveFailed => "profileSaveFailed",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SignUpFailure {
    Creation,
    Setup,
    PhotoUpload,
    Profile,
    DraftStorage,
    Restore,
    Restart,
    /// Every relay refused it for its size; the same again fails again.
    TooLarge,
}

/// The failure of a submission that stopped with `error` during `phase`.
pub fn submission_failure(error: Option<&OpenError>, phase: SignUpPhase) -> SignUpFailure {
    if matches!(
        error,
        Some(OpenError::Command(CommandError::EventTooLarge { .. }))
    ) {
        return SignUpFailure::TooLarge;
    }
    match phase {
        SignUpPhase::Creating => SignUpFailure::Creation,
        SignUpPhase::FinishingSetup => SignUpFailure::Setup,
        SignUpPhase::UploadingPhoto => SignUpFailure::PhotoUpload,
        _ => SignUpFailure::Profile,
    }
}

/// The sign-up as its screen shows it.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SignUpView {
    /// Counts the changes: show no older one.
    pub version: U64Text,
    /// Changes when the form starts afresh: failures before it are not the new form's.
    pub form: U64Text,
    /// What was entered, as the journal has it: the field starts with it.
    pub display_name: String,
    pub has_valid_name: bool,
    /// Changes with the photo, which `signUpPhoto` reads. None without one.
    pub photo: Option<U64Text>,
    pub phase: SignUpPhase,
    pub failure: Option<SignUpFailure>,
    /// Changes with every failure, also when the same one comes again.
    pub failures: u32,
    /// Whether Try again is offered for the failure.
    pub offers_retry: bool,
    pub finished: bool,
    pub resetting: bool,
    /// Something runs: nothing is sent meanwhile.
    pub busy: bool,
    pub submitting: bool,
    /// It was submitted: starting over is offered.
    pub submitted: bool,
    /// The user agreed to start over, and it is not finished.
    pub reset_pending: bool,
    /// A journal could not be matched with the accounts. Only discarding it goes on.
    pub restoration_blocked: bool,
    /// The form is to be shown without being asked for: an earlier run left it unfinished.
    pub presents: bool,
    /// The invite link the sign-up leads to, until its chat is opened.
    pub invite: Option<SignUpInvite>,
    /// The account of this sign-up, which is not to be used before it is finished.
    pub held: Option<String>,
}
redact!(SignUpView);

/// What the screen asks of the sign-up.
#[derive(Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SignUpCommand {
    /// Before the form is shown: finishes a start-over the user agreed to, and writes what is kept.
    Prepare,
    /// After it. A form that was not submitted is gone.
    Close,
    Edit {
        display_name: String,
    },
    /// None removes it. Not done, and the one before kept, when it cannot be written.
    SetPhoto {
        photo: Option<ProfilePhoto>,
    },
    /// Done with the account to open the app with, which `Entered` answers.
    Submit,
    /// What runs stops where it is: the screen is gone, or the runtime closes.
    Cancel,
    /// The app was opened with the account, or could not be.
    Entered {
        entered: bool,
    },
    /// Removes the unfinished account from this device and empties the form.
    StartOver,
    /// Only the form of a journal that could not be restored: which account is whose is not known.
    Discard,
    /// Reads the journal again.
    RetryRestoration,
    /// Writes the edits now.
    Save,
    /// A newer one replaces it.
    HoldInvite {
        invite: SignUpInvite,
    },
    /// Its chat was opened, with whichever profile.
    DropInvite,
}
redact!(SignUpCommand);

/// What a command did.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SignUpAnswer {
    pub done: bool,
    /// The account to open the app with, after a submission.
    pub enter: Option<EnteredAccount>,
    pub view: SignUpView,
}
redact!(SignUpAnswer);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EnteredAccount {
    pub account_ref: String,
    pub account_id_hex: String,
}
redact!(EnteredAccount);

/// The form: what createIdentity.ts's model was. A new one replaces it when the form starts afresh.
struct Form {
    display_name: String,
    photo: Option<ProfilePhoto>,
    phase: SignUpPhase,
    failure: Option<SignUpFailure>,
    failures: u32,
    finished: bool,
    resetting: bool,
    restoration_blocked: bool,
    journal: SignUpJournal,
    configured: bool,
    identity: Option<SignUpAccount>,
    existing_profile: Option<UserProfile>,
    uploaded_photo_url: Option<String>,
}

impl Form {
    fn new() -> Self {
        Self {
            display_name: String::new(),
            photo: None,
            phase: SignUpPhase::Editing,
            failure: None,
            failures: 0,
            finished: false,
            resetting: false,
            restoration_blocked: false,
            journal: SignUpJournal::new(None),
            configured: false,
            identity: None,
            existing_profile: None,
            uploaded_photo_url: None,
        }
    }

    fn submitting(&self) -> bool {
        self.phase.submitting()
    }

    fn busy(&self) -> bool {
        self.submitting() || self.resetting
    }

    fn reset_pending(&self) -> bool {
        self.journal.stage == SignUpStage::Resetting
    }

    fn has_valid_name(&self) -> bool {
        pc_rules::text::display_name(Some(&self.display_name)).is_some()
    }

    fn fail(&mut self, failure: SignUpFailure) {
        self.failure = Some(failure);
        self.failures += 1;
    }

    /// The account of this sign-up, which is not to be used before it is finished.
    fn blocks(&self) -> Option<String> {
        if self.finished {
            return None;
        }
        self.identity
            .as_ref()
            .map(|account| account.account_id_hex.clone())
            .or_else(|| self.journal.account_id_hex.clone())
    }

    /// What was published, or is being, is no longer what is entered.
    fn invalidate_completion_after_edits(&mut self) {
        let stage = self.journal.stage;
        if stage != SignUpStage::Completed && stage != SignUpStage::Publishing {
            return;
        }
        let same = self.journal.display_name == self.display_name
            && self.journal.photo == self.photo
            && self.journal.uploaded_photo_url == self.uploaded_photo_url;
        if !same {
            self.journal.stage = if self.identity.is_some() {
                SignUpStage::Setup
            } else {
                SignUpStage::Editing
            };
        }
    }

    /// What is entered goes into the journal, which is written when it is kept.
    fn checkpoint(
        &mut self,
        store: &JournalStore,
        stage: Option<SignUpStage>,
    ) -> Result<(), JournalError> {
        if self.restoration_blocked {
            return Err(JournalError::Unreadable);
        }
        self.invalidate_completion_after_edits();
        if let Some(stage) = stage {
            self.journal.stage = stage;
        }
        if !self.journal.is_kept() {
            return Ok(());
        }
        self.journal.display_name.clone_from(&self.display_name);
        self.journal.photo.clone_from(&self.photo);
        self.journal
            .uploaded_photo_url
            .clone_from(&self.uploaded_photo_url);
        if let Some(identity) = &self.identity {
            self.journal.account_ref = Some(identity.account_ref.clone());
            self.journal.account_id_hex = Some(identity.account_id_hex.clone());
        }
        self.journal.revision += 1;
        store.save(&self.journal)
    }

    /// The invite stays: starting over is still for the inviter's chat.
    fn forget_entries(&mut self, store: &JournalStore) {
        self.identity = None;
        self.existing_profile = None;
        self.uploaded_photo_url = None;
        self.journal = SignUpJournal::new(self.journal.invite.clone());
        self.display_name.clear();
        self.photo = None;
        self.phase = SignUpPhase::Editing;
        // The invite is in memory still; a restart loses it.
        let _ = store.save(&self.journal);
    }

    /// Once. `restored` is what an earlier run of the app left.
    fn configure(
        &mut self,
        restored: Option<SignUpJournal>,
        account: Option<SignUpAccount>,
        profile: Option<UserProfile>,
    ) {
        if self.configured {
            return;
        }
        self.configured = true;
        let Some(restored) = restored.filter(SignUpJournal::is_kept) else {
            return;
        };
        self.uploaded_photo_url
            .clone_from(&restored.uploaded_photo_url);
        self.identity = account;
        self.existing_profile = profile;
        self.display_name.clone_from(&restored.display_name);
        self.photo.clone_from(&restored.photo);
        self.journal = restored;
    }

    fn save(&mut self, store: &JournalStore) {
        if self.restoration_blocked || self.finished || self.busy() {
            return;
        }
        if self.checkpoint(store, None).is_err() {
            self.fail(SignUpFailure::DraftStorage);
        }
    }
}

/// What the sign-up keeps beside its form: signUp.ts's.
struct State {
    form: Form,
    /// Counts the forms.
    forms: u64,
    version: u64,
    photos: u64,
    restored: bool,
    presents: bool,
    /// The invite of a sign-up that an earlier run finished, which nobody opened the chat of yet.
    left_invite: Option<SignUpInvite>,
    /// Each run has its number; those up to this one are cancelled.
    runs: u64,
    cancelled_through: u64,
    /// Each edit's number: a write waits for the last.
    edits: u64,
}

/// The app's sign-up. There is one, whichever account is active.
pub struct SignUp {
    state: Mutex<State>,
    store: JournalStore,
    changes: watch::Sender<SignUpView>,
    /// One restoration, or one command that runs steps, at a time.
    running: tokio::sync::Mutex<()>,
}

impl SignUp {
    pub fn new(store: JournalStore) -> Self {
        let state = State {
            form: Form::new(),
            forms: 0,
            version: 0,
            photos: 0,
            restored: false,
            presents: false,
            left_invite: None,
            runs: 0,
            cancelled_through: 0,
            edits: 0,
        };
        let view = view_of(&state);
        Self {
            state: Mutex::new(state),
            store,
            changes: watch::Sender::new(view),
            running: tokio::sync::Mutex::new(()),
        }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Changes the state and tells the screens.
    fn change<T>(&self, change: impl FnOnce(&mut State, &JournalStore) -> T) -> T {
        let mut state = self.lock();
        let answer = change(&mut state, &self.store);
        state.version += 1;
        let view = view_of(&state);
        drop(state);
        self.changes.send_replace(view);
        answer
    }

    pub fn view(&self) -> SignUpView {
        view_of(&self.lock())
    }

    pub fn follow(&self) -> (SignUpView, watch::Receiver<SignUpView>) {
        let changes = self.changes.subscribe();
        (self.view(), changes)
    }

    /// Takes over the journal the web view kept (W-15), unless there is one here. True when it is here now.
    pub fn import(&self, value: &str) -> bool {
        self.store.import(value)
    }

    /// The photo the view's `photo` stands for.
    pub fn photo(&self) -> Option<ProfilePhoto> {
        self.lock().form.photo.clone()
    }

    fn replace_form(state: &mut State) {
        state.form = Form::new();
        state.forms += 1;
        state.photos += 1;
    }

    fn run_number(&self) -> u64 {
        self.change(|state, _| {
            state.runs += 1;
            state.runs
        })
    }

    fn cancelled(&self, run: u64) -> bool {
        self.lock().cancelled_through >= run
    }

    pub fn cancel(&self) {
        self.change(|state, _| state.cancelled_through = state.runs);
    }

    /// Everything was erased: the journal too, and the form is a new one.
    pub fn forget(&self) {
        self.change(|state, store| {
            let _ = store.discard_all();
            Self::replace_form(state);
            state.form.configured = true;
            state.restored = true;
            state.presents = false;
            state.left_invite = None;
            state.cancelled_through = state.runs;
        });
    }

    /// Whether the journal was read since the app started.
    pub fn restored(&self) -> bool {
        self.lock().restored
    }

    /// What an earlier run left, with the accounts there are: once. A transient error leaves it to the next time.
    pub async fn restore<S: SignUpSteps>(&self, steps: &S) -> Result<SignUpView, OpenError> {
        let _running = self.running.lock().await;
        if !self.restored() {
            run::restore(self, steps).await?;
            self.change(|state, _| state.restored = true);
        }
        Ok(self.view())
    }

    pub async fn send<S: SignUpSteps>(
        self: &Arc<Self>,
        steps: &S,
        command: SignUpCommand,
    ) -> SignUpAnswer {
        let (done, enter) = match command {
            SignUpCommand::Prepare => (self.prepare(steps).await, None),
            SignUpCommand::Close => (self.close(), None),
            SignUpCommand::Edit { display_name } => (self.edit(display_name), None),
            SignUpCommand::SetPhoto { photo } => (self.set_photo(photo), None),
            SignUpCommand::Submit => {
                let enter = run::submit(self, steps).await;
                (enter.is_some(), enter)
            }
            SignUpCommand::Cancel => {
                self.cancel();
                (true, None)
            }
            SignUpCommand::Entered { entered } => (self.entered(entered), None),
            SignUpCommand::StartOver => (run::start_over(self, steps).await, None),
            SignUpCommand::Discard => (self.discard(), None),
            SignUpCommand::RetryRestoration => (self.retry_restoration(steps).await, None),
            SignUpCommand::Save => {
                self.change(|state, store| state.form.save(store));
                (true, None)
            }
            SignUpCommand::HoldInvite { invite } => (self.set_invite(Some(invite)), None),
            SignUpCommand::DropInvite => {
                self.change(|state, _| state.left_invite = None);
                (self.set_invite(None), None)
            }
        };
        SignUpAnswer {
            done,
            enter: enter.map(|account| EnteredAccount {
                account_ref: account.account_ref,
                account_id_hex: account.account_id_hex,
            }),
            view: self.view(),
        }
    }

    async fn prepare<S: SignUpSteps>(self: &Arc<Self>, steps: &S) -> bool {
        self.change(|state, _| {
            if state.form.finished {
                state.presents = false;
                Self::replace_form(state);
            }
            state.form.configured = true;
        });
        let (blocked, pending, failed) = {
            let state = self.lock();
            let form = &state.form;
            (
                form.restoration_blocked,
                form.reset_pending(),
                form.failure == Some(SignUpFailure::Restart),
            )
        };
        // The user agreed to it; it is finished before anything else. A failed one waits for the user.
        if !blocked && pending && !failed && !run::start_over(self, steps).await {
            return false;
        }
        self.change(|state, store| state.form.save(store));
        true
    }

    fn close(&self) -> bool {
        self.change(|state, _| {
            let form = &state.form;
            let open = form.phase == SignUpPhase::Editing
                || matches!(
                    form.phase,
                    SignUpPhase::CreationFailed
                        | SignUpPhase::SetupFailed
                        | SignUpPhase::ProfileSaveFailed
                );
            if !open || form.resetting {
                return false;
            }
            state.presents = false;
            if form.finished || (!form.journal.is_kept() && !form.restoration_blocked) {
                Self::replace_form(state);
            }
            true
        })
    }

    fn edit(self: &Arc<Self>, display_name: String) -> bool {
        let edit = self.change(|state, _| {
            if state.form.busy() {
                return None;
            }
            state.form.display_name = display_name;
            state.edits += 1;
            Some(state.edits)
        });
        let Some(edit) = edit else { return false };
        // Saves the edits of a submitted form a moment later.
        let sign_up = Arc::clone(self);
        tokio::spawn(async move {
            tokio::time::sleep(SAVE_DELAY).await;
            sign_up.change(|state, store| {
                let form = &state.form;
                if state.edits == edit && form.journal.is_kept() && !form.restoration_blocked {
                    state.form.save(store);
                }
            });
        });
        true
    }

    fn set_photo(&self, photo: Option<ProfilePhoto>) -> bool {
        self.change(|state, store| {
            let form = &mut state.form;
            if form.busy() || form.reset_pending() || form.restoration_blocked || form.finished {
                return true;
            }
            state.edits += 1;
            let before = (
                form.photo.clone(),
                form.journal.clone(),
                form.uploaded_photo_url.take(),
            );
            let removed = photo.is_none();
            form.photo = photo;
            if form.checkpoint(store, None).is_err() {
                (form.photo, form.journal, form.uploaded_photo_url) = before;
                return false;
            }
            state.photos += 1;
            let form = &mut state.form;
            if form.failure == Some(SignUpFailure::DraftStorage) {
                form.failure = None;
            }
            if removed && form.failure == Some(SignUpFailure::PhotoUpload) {
                form.failure = None;
                form.phase = SignUpPhase::Editing;
            }
            true
        })
    }

    /// The app goes on with the account, or could not. The journal stays until it did.
    fn entered(&self, entered: bool) -> bool {
        self.change(|state, store| {
            let form = &mut state.form;
            if !form.finished || form.phase != SignUpPhase::FinishingSetup {
                return false;
            }
            if entered {
                // It says "completed", and the next start clears it.
                let _ = store.clear(&form.journal.id);
                return true;
            }
            form.finished = false;
            log::warn!("Sign-up failed stage=finishingSetup code=other");
            form.phase = SignUpPhase::SetupFailed;
            form.fail(SignUpFailure::Setup);
            true
        })
    }

    fn discard(&self) -> bool {
        self.change(|state, store| {
            let form = &mut state.form;
            if !form.restoration_blocked || form.busy() {
                return false;
            }
            if store.discard_unrestorable().is_err() {
                form.fail(SignUpFailure::Restore);
                return false;
            }
            form.forget_entries(store);
            form.restoration_blocked = false;
            form.failure = None;
            true
        })
    }

    async fn retry_restoration<S: SignUpSteps>(&self, steps: &S) -> bool {
        let _running = self.running.lock().await;
        if !self.lock().form.restoration_blocked {
            return false;
        }
        self.change(|state, _| {
            Self::replace_form(state);
            state.restored = false;
            state.presents = false;
        });
        if run::restore(self, steps).await.is_ok() {
            self.change(|state, _| state.restored = true);
            return true;
        }
        // It could not be read at all: as it was.
        self.change(|state, _| {
            state.restored = true;
            state.presents = true;
            state.form.restoration_blocked = true;
            state.form.fail(SignUpFailure::Restore);
        });
        false
    }

    /// It is written at once, so that a restart keeps it; a form that was not submitted goes with it.
    fn set_invite(&self, invite: Option<SignUpInvite>) -> bool {
        self.change(|state, store| {
            let form = &mut state.form;
            if form.journal.invite == invite {
                return true;
            }
            if invite.is_none() && !form.journal.requires_recovery() {
                // What could not be removed is an invite the next start leads to again.
                let _ = store.clear(&form.journal.id);
                form.journal = SignUpJournal::new(None);
                form.journal.display_name.clone_from(&form.display_name);
                form.journal.photo.clone_from(&form.photo);
                return true;
            }
            form.journal.invite = invite;
            form.journal.revision += 1;
            if form.restoration_blocked || form.busy() {
                return true;
            }
            // It is in memory: the sign-up still leads to the chat.
            let _ = form.checkpoint(store, None);
            true
        })
    }
}

/// Follows the sign-up for the page.
pub struct SignUpChanges(pub watch::Receiver<SignUpView>);

impl SubscriptionSource for SignUpChanges {
    type Item = SignUpView;
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<SignUpView> {
        match self.0.changed().await {
            Ok(()) => Received::Item(self.0.borrow_and_update().clone()),
            Err(_) => Received::Ended(None),
        }
    }
}

fn view_of(state: &State) -> SignUpView {
    let form = &state.form;
    SignUpView {
        version: U64Text(state.version),
        form: U64Text(state.forms),
        display_name: form.display_name.clone(),
        has_valid_name: form.has_valid_name(),
        photo: form.photo.as_ref().map(|_| U64Text(state.photos)),
        phase: form.phase,
        failure: form.failure,
        failures: form.failures,
        offers_retry: form
            .failure
            .is_some_and(|failure| failure != SignUpFailure::TooLarge),
        finished: form.finished,
        resetting: form.resetting,
        busy: form.busy(),
        submitting: form.submitting(),
        submitted: form.journal.requires_recovery(),
        reset_pending: form.reset_pending(),
        restoration_blocked: form.restoration_blocked,
        presents: state.presents && !form.finished,
        invite: form
            .journal
            .invite
            .clone()
            .or_else(|| state.left_invite.clone()),
        held: form.blocks(),
    }
}
