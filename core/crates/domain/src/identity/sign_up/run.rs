// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/CreateIdentityViewModel.swift (createAndFinish,
// savePendingProfile, startOver) and whitenoise-ios/whitenoise-ios/Onboarding/SignUpRecovery.swift
//! The steps a submission, a start-over and a restoration take, in order. The state is changed between them, never
//! across one.

use std::time::Duration;

use tokio::time::Instant;

use super::{
    SignUp, SignUpFailure, SignUpPhase, SignUpSteps,
    journal::{JournalError, SignUpAccount, SignUpStage, recovered_account},
    submission_failure,
};
use crate::{accounts::AccountSetupReadiness, error::CommandError, subscriptions::OpenError};

/// How long a setup is waited for, and how often it is asked about meanwhile.
pub const SETUP_TIMEOUT: Duration = Duration::from_secs(60);
pub const SETUP_POLL: Duration = Duration::from_millis(250);

/// Why a run stopped.
#[derive(Debug)]
pub(super) enum Stop {
    Cancelled,
    Journal(JournalError),
    Failed(OpenError),
    /// The media server answered with an address that cannot be used, or the setup did not come.
    Other,
}

impl From<OpenError> for Stop {
    fn from(error: OpenError) -> Self {
        Self::Failed(error)
    }
}

impl From<JournalError> for Stop {
    fn from(error: JournalError) -> Self {
        Self::Journal(error)
    }
}

struct Run<'a, S> {
    sign_up: &'a SignUp,
    steps: &'a S,
    number: u64,
}

impl<S: SignUpSteps> Run<'_, S> {
    fn check(&self) -> Result<(), Stop> {
        if self.sign_up.cancelled(self.number) {
            Err(Stop::Cancelled)
        } else {
            Ok(())
        }
    }

    fn phase(&self, phase: SignUpPhase) {
        self.sign_up.change(|state, _| state.form.phase = phase);
    }

    fn checkpoint(&self, stage: Option<SignUpStage>) -> Result<(), Stop> {
        Ok(self
            .sign_up
            .change(|state, store| state.form.checkpoint(store, stage))?)
    }

    /// Until the account can be invited. `retry` when an earlier attempt was cut short: then MDK is started again first
    /// when the setup is still `localReady` or `publishing`, which resumes it.
    async fn wait_for_setup(&self, account: &SignUpAccount, retry: bool) -> Result<(), Stop> {
        if retry {
            self.check()?;
            self.steps.resume_setup(&account.account_ref).await?;
        }
        let deadline = Instant::now() + SETUP_TIMEOUT;
        loop {
            self.check()?;
            let readiness = self.steps.readiness(&account.account_ref).await?;
            self.check()?;
            match readiness {
                AccountSetupReadiness::NetworkReady => return Ok(()),
                AccountSetupReadiness::RecoveryRequired => return Err(Stop::Other),
                _ => {}
            }
            let now = Instant::now();
            if now >= deadline {
                return Err(Stop::Other);
            }
            tokio::time::sleep(SETUP_POLL.min(deadline - now)).await;
        }
    }

    async fn save_pending_profile(&self, account: &SignUpAccount) -> Result<(), Stop> {
        let photo = {
            let state = self.sign_up.lock();
            let form = &state.form;
            form.photo
                .clone()
                .filter(|_| form.uploaded_photo_url.is_none())
        };
        if let Some(photo) = photo {
            self.phase(SignUpPhase::UploadingPhoto);
            self.checkpoint(Some(SignUpStage::Uploading))?;
            self.check()?;
            let url = self
                .steps
                .upload_photo(&account.account_ref, &photo)
                .await?;
            let url = pc_rules::text::image_url(Some(&url)).ok_or(Stop::Other)?;
            self.sign_up
                .change(|state, _| state.form.uploaded_photo_url = Some(url));
        }
        self.check()?;
        self.phase(SignUpPhase::SavingProfile);
        self.checkpoint(Some(SignUpStage::Publishing))?;
        self.check()?;
        let profile = {
            let state = self.sign_up.lock();
            let form = &state.form;
            let name = pc_rules::text::display_name(Some(&form.display_name));
            let existing = form.existing_profile.as_ref();
            crate::accounts::UserProfile {
                name: name.clone(),
                display_name: name,
                // The form has no About; one published before, by an earlier version of this form, stays.
                about: existing.and_then(|it| it.about.clone()),
                picture: form.uploaded_photo_url.clone(),
                banner: existing.and_then(|it| it.banner.clone()),
                nip05: existing.and_then(|it| it.nip05.clone()),
                lud16: existing.and_then(|it| it.lud16.clone()),
            }
        };
        self.steps
            .publish_profile(&account.account_ref, profile)
            .await?;
        Ok(())
    }

    /// The journal says "completed", and the app goes on with the account.
    fn finish(&self, account: SignUpAccount) -> Result<SignUpAccount, Stop> {
        self.phase(SignUpPhase::FinishingSetup);
        self.checkpoint(Some(SignUpStage::Completed))?;
        self.sign_up.change(|state, _| state.form.finished = true);
        Ok(account)
    }

    /// The new profile's note to self (#395), then the app. A sign-up that is resumed asks again; the steps keep the
    /// one they made. A failure is the setup's, and Try again makes it.
    async fn note_and_finish(&self, account: SignUpAccount) -> Result<SignUpAccount, Stop> {
        self.phase(SignUpPhase::FinishingSetup);
        self.check()?;
        self.steps.make_note_to_self(&account).await?;
        self.check()?;
        self.finish(account)
    }

    async fn create_and_finish(&self) -> Result<SignUpAccount, Stop> {
        let (retry, publication_may_have_completed, requires_recovery) = {
            let state = self.sign_up.lock();
            let form = &state.form;
            (
                form.identity.is_some() || form.journal.baseline_account_ids.is_some(),
                form.journal.stage == SignUpStage::Publishing,
                form.journal.requires_recovery(),
            )
        };
        self.check()?;
        if !requires_recovery {
            self.checkpoint(Some(SignUpStage::Creating))?;
        }
        let (has_identity, journal) = {
            let state = self.sign_up.lock();
            (state.form.identity.is_some(), state.form.journal.clone())
        };
        if !has_identity && journal.baseline_account_ids.is_some() {
            let accounts = self.steps.list_accounts().await?;
            if let Some(recovered) = recovered_account(&journal, &accounts)? {
                let profile = self.steps.load_profile(&recovered.account_id_hex).await?;
                self.sign_up.change(|state, _| {
                    state.form.identity = Some(recovered);
                    state.form.existing_profile = profile;
                });
            }
        }
        if self.sign_up.lock().form.identity.is_none() {
            self.phase(SignUpPhase::Creating);
            if self
                .sign_up
                .lock()
                .form
                .journal
                .baseline_account_ids
                .is_none()
            {
                let accounts = self.steps.list_accounts().await?;
                self.sign_up.change(|state, _| {
                    state.form.journal.baseline_account_ids =
                        Some(accounts.into_iter().map(|it| it.account_id_hex).collect());
                });
            }
            self.checkpoint(Some(SignUpStage::Creating))?;
            self.check()?;
            let initial = self.sign_up.lock().form.journal.initial_profile();
            let (account, profile) = self.steps.create_identity(initial).await?;
            self.sign_up.change(|state, _| {
                state.form.identity = Some(account);
                state.form.existing_profile = Some(profile);
            });
        }
        let account = self
            .sign_up
            .lock()
            .form
            .identity
            .clone()
            .ok_or(Stop::Other)?;
        // "completed" is noted after the note to self was made.
        if self.sign_up.lock().form.journal.stage == SignUpStage::Completed {
            return self.finish(account);
        }

        self.phase(SignUpPhase::FinishingSetup);
        self.checkpoint(Some(if publication_may_have_completed {
            SignUpStage::Publishing
        } else {
            SignUpStage::Setup
        }))?;
        self.check()?;
        self.wait_for_setup(&account, retry).await?;
        self.check()?;
        if publication_may_have_completed {
            let profile = self.steps.load_profile(&account.account_id_hex).await?;
            let journal = self.sign_up.lock().form.journal.clone();
            if profile.is_some_and(|it| journal.matches_published_profile(&it)) {
                return self.note_and_finish(account).await;
            }
        }
        let nothing_left = {
            let state = self.sign_up.lock();
            let form = &state.form;
            let published = form
                .existing_profile
                .as_ref()
                .is_some_and(|it| form.journal.matches_published_profile(it));
            // The name and the text went out with the identity's creation.
            form.photo.is_none() && form.uploaded_photo_url.is_none() && published
        };
        if nothing_left {
            return self.note_and_finish(account).await;
        }
        self.phase(SignUpPhase::SavingProfile);
        self.save_pending_profile(&account).await?;
        self.check()?;
        self.note_and_finish(account).await
    }
}

/// Submits the form: the account to open the app with, or none when it did not finish.
pub(super) async fn submit<S: SignUpSteps>(sign_up: &SignUp, steps: &S) -> Option<SignUpAccount> {
    // Once: a second press while it runs, or while the journal is read, does nothing.
    let _running = sign_up.running.try_lock().ok()?;
    let resumes = sign_up.change(|state, _| {
        let form = &mut state.form;
        let blocked =
            form.busy() || form.finished || form.restoration_blocked || form.reset_pending();
        if blocked || !form.has_valid_name() {
            return None;
        }
        state.edits += 1;
        form.invalidate_completion_after_edits();
        let resumes = form.identity.is_some() || form.journal.baseline_account_ids.is_some();
        form.phase = if resumes {
            SignUpPhase::FinishingSetup
        } else {
            SignUpPhase::Creating
        };
        form.failure = None;
        Some(resumes)
    });
    resumes?;
    let run = Run {
        sign_up,
        steps,
        number: sign_up.run_number(),
    };
    let stop = match run.create_and_finish().await {
        Ok(account) => return Some(account),
        Err(stop) => stop,
    };
    sign_up.change(|state, _| {
        let form = &mut state.form;
        let phase = form.phase;
        if matches!(stop, Stop::Cancelled) {
            form.phase = SignUpPhase::Editing;
            return;
        }
        let failed_phase = if form.identity.is_none() {
            SignUpPhase::CreationFailed
        } else if phase == SignUpPhase::FinishingSetup {
            SignUpPhase::SetupFailed
        } else {
            SignUpPhase::ProfileSaveFailed
        };
        let code = match &stop {
            Stop::Failed(OpenError::Command(error)) => error.code(),
            _ => "other",
        };
        log::warn!("Sign-up failed stage={} code={code}", phase.name());
        form.phase = failed_phase;
        match stop {
            Stop::Journal(JournalError::WriteFailed) => form.fail(SignUpFailure::DraftStorage),
            Stop::Journal(_) => {
                form.restoration_blocked = true;
                form.fail(SignUpFailure::Restore);
            }
            Stop::Failed(error) => form.fail(submission_failure(Some(&error), phase)),
            Stop::Cancelled | Stop::Other => form.fail(submission_failure(None, phase)),
        }
    });
    None
}

/// Removes the unfinished account from this device and empties the form.
pub(super) async fn start_over<S: SignUpSteps>(sign_up: &SignUp, steps: &S) -> bool {
    let allowed = sign_up.change(|state, _| {
        let form = &mut state.form;
        if form.busy() || form.finished || form.restoration_blocked {
            return false;
        }
        state.edits += 1;
        form.resetting = true;
        form.failure = None;
        true
    });
    if !allowed {
        return false;
    }
    let run = Run {
        sign_up,
        steps,
        number: sign_up.run_number(),
    };
    let result: Result<(), Stop> = async {
        run.checkpoint(Some(SignUpStage::Resetting))?;
        let journal = sign_up.lock().form.journal.clone();
        let identity = recovered_account(&journal, &steps.list_accounts().await?)?;
        sign_up.change(|state, _| state.form.identity.clone_from(&identity));
        run.checkpoint(Some(SignUpStage::Resetting))?;
        if let Some(identity) = identity {
            run.check()?;
            steps.remove_account(&identity).await?;
        }
        sign_up.store.clear(&journal.id)?;
        sign_up.change(|state, store| state.form.forget_entries(store));
        Ok(())
    }
    .await;
    sign_up.change(|state, _| {
        let form = &mut state.form;
        form.resetting = false;
        match &result {
            Ok(()) => {}
            Err(Stop::Journal(error)) if *error != JournalError::WriteFailed => {
                form.restoration_blocked = true;
                form.fail(SignUpFailure::Restore);
            }
            Err(Stop::Cancelled) => {}
            Err(_) => form.fail(SignUpFailure::Restart),
        }
    });
    result.is_ok()
}

/// They say nothing about the journal: the app starts again, and asks again.
fn is_transient(error: &OpenError) -> bool {
    match error {
        OpenError::Runtime(_) => true,
        OpenError::Command(error) => matches!(
            error,
            CommandError::RuntimeBusy
                | CommandError::RuntimeStopping
                | CommandError::StorageBusy { .. }
                | CommandError::StorageClosed { .. }
                | CommandError::KeystoreUnavailable { .. }
        ),
        OpenError::Scope(_) => false,
    }
}

/// The note to self comes after the profile, so a sign-up cut short once that was published may not have it yet
/// (#395). One that cannot be made now leaves the form, whose Continue makes it.
async fn made_note<S: SignUpSteps>(steps: &S, account: &SignUpAccount) -> bool {
    steps.make_note_to_self(account).await.is_ok()
}

/// What an earlier run left, with the accounts there are.
pub(super) async fn restore<S: SignUpSteps>(sign_up: &SignUp, steps: &S) -> Result<(), OpenError> {
    let store = &sign_up.store;
    let saved = match store.load() {
        Ok(Some(saved)) => saved,
        Ok(None) => {
            sign_up.change(|state, _| state.form.configure(None, None, None));
            return Ok(());
        }
        Err(_) => {
            block(sign_up, None);
            return Ok(());
        }
    };
    let result: Result<Option<(_, _, _)>, Stop> = async {
        let mut journal = saved.clone();
        let accounts = steps.list_accounts().await?;
        let account = recovered_account(&journal, &accounts)?;
        let mut profile = None;
        if let Some(account) = account
            .as_ref()
            .filter(|_| journal.stage != SignUpStage::Resetting)
        {
            journal.account_id_hex = Some(account.account_id_hex.clone());
            journal.account_ref = Some(account.account_ref.clone());
            profile = steps.load_profile(&account.account_id_hex).await?;
            let readiness = steps.readiness(&account.account_ref).await?;
            let published = profile
                .as_ref()
                .is_some_and(|it| journal.matches_published_profile(it));
            let done = journal.stage == SignUpStage::Completed
                || (journal.stage == SignUpStage::Publishing
                    && published
                    && made_note(steps, account).await);
            if readiness == AccountSetupReadiness::NetworkReady && done {
                // It was published just before the app could note that it is finished. Its invite still leads to
                // the chat.
                store.clear(&journal.id)?;
                sign_up.change(|state, _| {
                    state.left_invite.clone_from(&journal.invite);
                    state.form.configure(None, None, None);
                });
                return Ok(None);
            }
        }
        journal.revision += 1;
        store.save(&journal)?;
        Ok(Some((journal, account, profile)))
    }
    .await;
    match result {
        Ok(None) => Ok(()),
        Ok(Some((journal, account, profile))) => {
            sign_up.change(|state, _| {
                state.form.configure(Some(journal), account, profile);
                state.presents = true;
                state.photos += 1;
            });
            Ok(())
        }
        Err(Stop::Failed(error)) if is_transient(&error) => Err(error),
        Err(_) => {
            block(sign_up, Some(saved));
            Ok(())
        }
    }
}

/// A journal that cannot be gone on with: only discarding it goes on.
fn block(sign_up: &SignUp, saved: Option<super::journal::SignUpJournal>) {
    sign_up.change(|state, _| {
        state.form.configure(saved, None, None);
        state.form.restoration_blocked = true;
        state.form.fail(SignUpFailure::Restore);
        state.presents = true;
        state.photos += 1;
    });
}
