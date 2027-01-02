// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/CreateIdentityOnboardingTests.swift
//! The sign-up with its steps scripted (`mod.rs`, `run.rs`).

use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use async_trait::async_trait;
use tokio::sync::watch;

use super::{
    SAVE_DELAY, SignUp, SignUpAnswer, SignUpCommand, SignUpFailure, SignUpPhase, SignUpSteps,
    journal::{
        JournalStore, Memory, ProfilePhoto, SignUpAccount, SignUpInvite, SignUpJournal, SignUpStage,
    },
    run::SETUP_TIMEOUT,
};
use crate::{
    accounts::{AccountSetupReadiness, UserProfile},
    error::CommandError,
    subscriptions::OpenError,
};

fn photo() -> ProfilePhoto {
    ProfilePhoto {
        data: "AQID".to_owned(),
        media_type: "image/jpeg".to_owned(),
        dim: "1x1".to_owned(),
    }
}

const UPLOADED: &str = "https://example.com/avatar.jpg";

fn profile(name: &str) -> UserProfile {
    UserProfile {
        name: Some(name.to_owned()),
        display_name: Some(name.to_owned()),
        about: None,
        picture: None,
        banner: None,
        nip05: None,
        lud16: None,
    }
}

struct Failure {
    times: u32,
    /// After the step did its work, as when the answer is lost.
    late: bool,
    error: CommandError,
}

#[derive(Clone)]
struct Hold {
    reached: watch::Sender<bool>,
    open: watch::Sender<bool>,
}

impl Hold {
    async fn reached(&self) {
        let _ = self.reached.subscribe().wait_for(|it| *it).await;
    }

    fn release(&self) {
        self.open.send_replace(true);
    }
}

#[derive(Default)]
struct World {
    accounts: Vec<SignUpAccount>,
    profiles: HashMap<String, UserProfile>,
    notes: HashSet<String>,
    readiness: Option<AccountSetupReadiness>,
    /// True: it answers as when it resumed an earlier setup, with a profile of its own.
    own_profile: bool,
    upload_answer: Option<String>,
    calls: Vec<(&'static str, String)>,
    failures: HashMap<&'static str, Failure>,
    holds: HashMap<&'static str, Hold>,
}

/// MDK as a script.
#[derive(Default)]
struct Script(Mutex<World>);

impl Script {
    fn world(&self) -> MutexGuard<'_, World> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn count(&self, name: &str) -> usize {
        self.world()
            .calls
            .iter()
            .filter(|(it, _)| *it == name)
            .count()
    }

    fn args(&self, name: &str) -> Vec<String> {
        let world = self.world();
        world
            .calls
            .iter()
            .filter(|(it, _)| *it == name)
            .map(|(_, args)| args.clone())
            .collect()
    }

    fn fail(&self, name: &'static str, times: u32, late: bool, error: CommandError) {
        self.world()
            .failures
            .insert(name, Failure { times, late, error });
    }

    fn hold(&self, name: &'static str) -> Hold {
        let hold = Hold {
            reached: watch::Sender::new(false),
            open: watch::Sender::new(false),
        };
        self.world().holds.insert(name, hold.clone());
        hold
    }

    fn add_account(&self, id: &str) {
        self.world().accounts.push(account(id));
    }

    async fn step<T>(
        &self,
        name: &'static str,
        args: String,
        work: impl FnOnce(&mut World) -> T,
    ) -> Result<T, OpenError> {
        let hold = {
            let mut world = self.world();
            world.calls.push((name, args));
            world.holds.get(name).cloned()
        };
        if let Some(hold) = hold {
            hold.reached.send_replace(true);
            let _ = hold.open.subscribe().wait_for(|it| *it).await;
        }
        let mut world = self.world();
        if let Some(failure) = world.failures.get_mut(name).filter(|it| it.times > 0) {
            failure.times -= 1;
            let (late, error) = (failure.late, failure.error.clone());
            if late {
                work(&mut world);
            }
            return Err(error.into());
        }
        Ok(work(&mut world))
    }
}

/// Every relay refused it for its size.
fn too_large() -> CommandError {
    CommandError::EventTooLarge {
        artifact: pc_marmot::error::OversizedArtifact::Other,
        size_class: pc_marmot::error::EventSizeClass::Over4Mib,
    }
}

fn account(id: &str) -> SignUpAccount {
    SignUpAccount {
        account_ref: id.to_owned(),
        account_id_hex: id.to_owned(),
        signed_out: false,
    }
}

#[async_trait]
impl SignUpSteps for Script {
    async fn list_accounts(&self) -> Result<Vec<SignUpAccount>, OpenError> {
        self.step("list_accounts", String::new(), |world| {
            world.accounts.clone()
        })
        .await
    }

    async fn load_profile(&self, account_id_hex: &str) -> Result<Option<UserProfile>, OpenError> {
        self.step("load_profile", account_id_hex.to_owned(), |world| {
            world.profiles.get(account_id_hex).cloned()
        })
        .await
    }

    async fn remove_account(&self, account: &SignUpAccount) -> Result<(), OpenError> {
        let id = account.account_id_hex.clone();
        self.step("remove_account", id.clone(), move |world| {
            world.accounts.retain(|it| it.account_id_hex != id);
        })
        .await
    }

    async fn create_identity(
        &self,
        initial: Option<UserProfile>,
    ) -> Result<(SignUpAccount, UserProfile), OpenError> {
        let args = serde_json::to_string(&initial).unwrap_or_default();
        self.step("create_identity", args, |world| {
            let own = UserProfile {
                name: Some("engine-name".to_owned()),
                display_name: Some("Engine Name".to_owned()),
                about: None,
                picture: None,
                banner: Some("https://example.com/banner.jpg".to_owned()),
                nip05: Some("engine@example.com".to_owned()),
                lud16: Some("engine@example.com".to_owned()),
            };
            let profile = initial.filter(|_| !world.own_profile).unwrap_or(own);
            let id = format!("{:x}", world.accounts.len() + 10).repeat(64)[..64].to_owned();
            world.accounts.push(account(&id));
            world.profiles.insert(id.clone(), profile.clone());
            (account(&id), profile)
        })
        .await
    }

    async fn resume_setup(&self, account_ref: &str) -> Result<(), OpenError> {
        self.step("resume_setup", account_ref.to_owned(), |_| ())
            .await
    }

    async fn readiness(&self, account_ref: &str) -> Result<AccountSetupReadiness, OpenError> {
        self.step("readiness", account_ref.to_owned(), |world| {
            world
                .readiness
                .unwrap_or(AccountSetupReadiness::NetworkReady)
        })
        .await
    }

    async fn upload_photo(
        &self,
        account_ref: &str,
        _photo: &ProfilePhoto,
    ) -> Result<String, OpenError> {
        self.step("upload_photo", account_ref.to_owned(), |world| {
            world
                .upload_answer
                .clone()
                .unwrap_or_else(|| UPLOADED.to_owned())
        })
        .await
    }

    async fn publish_profile(
        &self,
        account_ref: &str,
        profile: UserProfile,
    ) -> Result<(), OpenError> {
        let args = serde_json::to_string(&profile).unwrap_or_default();
        let id = account_ref.to_owned();
        self.step("publish_profile", args, move |world| {
            world.profiles.insert(id, profile);
        })
        .await
    }

    async fn make_note_to_self(&self, account: &SignUpAccount) -> Result<(), OpenError> {
        let id = account.account_id_hex.clone();
        self.step("make_note_to_self", id.clone(), move |world| {
            world.notes.insert(id);
        })
        .await
    }
}

struct Fixture {
    memory: Memory,
    script: Arc<Script>,
    sign_up: Arc<SignUp>,
}

impl Fixture {
    fn new() -> Self {
        Self::with(Memory::default(), Arc::new(Script::default()))
    }

    fn with(memory: Memory, script: Arc<Script>) -> Self {
        let sign_up = Arc::new(SignUp::new(JournalStore::in_memory(memory.clone())));
        Self {
            memory,
            script,
            sign_up,
        }
    }

    /// The app starts again, with what this one left.
    fn restarted(&self) -> Self {
        Self::with(self.memory.clone(), Arc::clone(&self.script))
    }

    async fn send(&self, command: SignUpCommand) -> SignUpAnswer {
        self.sign_up.send(&*self.script, command).await
    }

    /// In the background, as the page's press is.
    fn spawn(&self, command: SignUpCommand) -> tokio::task::JoinHandle<SignUpAnswer> {
        let (sign_up, script) = (Arc::clone(&self.sign_up), Arc::clone(&self.script));
        tokio::spawn(async move { sign_up.send(&*script, command).await })
    }

    async fn edit(&self, name: &str) {
        self.send(SignUpCommand::Edit {
            display_name: name.to_owned(),
        })
        .await;
    }

    async fn set_photo(&self, photo: Option<ProfilePhoto>) -> bool {
        self.send(SignUpCommand::SetPhoto { photo }).await.done
    }

    /// Submits, and opens the app with the account when it answers one.
    async fn submit(&self) -> SignUpAnswer {
        let answer = self.send(SignUpCommand::Submit).await;
        if answer.enter.is_some() {
            self.send(SignUpCommand::Entered { entered: true }).await;
        }
        answer
    }

    async fn restore(&self) -> super::SignUpView {
        self.sign_up
            .restore(&*self.script)
            .await
            .expect("the journal is read")
    }

    fn saved(&self) -> Option<SignUpJournal> {
        self.memory
            .text()
            .map(|text| serde_json::from_str(&text).expect("a journal"))
    }

    fn view(&self) -> super::SignUpView {
        self.sign_up.view()
    }
}

#[tokio::test(start_paused = true)]
async fn the_name_starts_empty_asks_for_nothing_and_is_needed() {
    let it = Fixture::new();
    it.send(SignUpCommand::Prepare).await;
    it.send(SignUpCommand::Prepare).await;
    let view = it.view();
    assert_eq!(view.display_name, "");
    assert_eq!(view.phase, SignUpPhase::Editing);
    assert!(!view.has_valid_name);
    assert!(it.script.world().calls.is_empty());
    it.edit(" \n ").await;
    assert!(!it.view().has_valid_name);
    assert!(it.submit().await.enter.is_none());
    assert!(it.script.world().calls.is_empty());
    it.edit("Ada").await;
    it.send(SignUpCommand::Prepare).await;
    assert!(it.view().has_valid_name);
    assert_eq!(it.view().display_name, "Ada");
}

#[tokio::test(start_paused = true)]
async fn a_submission_publishes_the_name_with_the_identity_and_nothing_again() {
    let it = Fixture::new();
    it.send(SignUpCommand::Prepare).await;
    it.edit("  Ada  ").await;
    let answer = it.submit().await;
    let created: UserProfile =
        serde_json::from_str(&it.script.args("create_identity")[0]).expect("a profile");
    assert!(created == profile("Ada"));
    assert_eq!(it.script.count("publish_profile"), 0);
    assert_eq!(it.script.count("make_note_to_self"), 1);
    let entered = answer.enter.expect("the account to open");
    assert_eq!(
        entered.account_id_hex,
        it.script.world().accounts[0].account_id_hex
    );
    assert!(it.view().finished);
    assert!(it.saved().is_none());
}

#[tokio::test(start_paused = true)]
async fn it_publishes_again_when_creation_had_a_profile_of_its_own_and_keeps_the_rest() {
    let it = Fixture::new();
    it.script.world().own_profile = true;
    it.edit("Ada").await;
    it.submit().await;
    let published: UserProfile =
        serde_json::from_str(&it.script.args("publish_profile")[0]).expect("a profile");
    assert_eq!(published.name.as_deref(), Some("Ada"));
    assert_eq!(published.about, None);
    assert_eq!(
        published.banner.as_deref(),
        Some("https://example.com/banner.jpg")
    );
    assert_eq!(published.nip05.as_deref(), Some("engine@example.com"));
}

#[tokio::test(start_paused = true)]
async fn it_runs_once_and_what_is_entered_stays_meanwhile() {
    let it = Fixture::new();
    let hold = it.script.hold("create_identity");
    it.edit("Alice").await;
    assert!(it.set_photo(Some(photo())).await);
    let submitting = it.spawn(SignUpCommand::Submit);
    hold.reached().await;
    assert_eq!(it.view().phase, SignUpPhase::Creating);
    assert!(it.view().busy);
    it.set_photo(None).await;
    it.edit("Bob").await;
    assert!(it.view().photo.is_some());
    assert_eq!(it.view().display_name, "Alice");
    assert!(!it.send(SignUpCommand::Submit).await.done);
    hold.release();
    assert!(submitting.await.expect("it ran").enter.is_some());
    assert_eq!(it.script.count("create_identity"), 1);
}

#[tokio::test(start_paused = true)]
async fn it_waits_for_the_network_before_it_uploads_and_publishes() {
    let it = Fixture::new();
    let hold = it.script.hold("readiness");
    it.edit("Alice").await;
    it.set_photo(Some(photo())).await;
    let submitting = it.spawn(SignUpCommand::Submit);
    hold.reached().await;
    assert_eq!(it.view().phase, SignUpPhase::FinishingSetup);
    assert_eq!(
        it.script.count("upload_photo") + it.script.count("publish_profile"),
        0
    );
    hold.release();
    assert!(submitting.await.expect("it ran").enter.is_some());
    let published: UserProfile =
        serde_json::from_str(&it.script.args("publish_profile")[0]).expect("a profile");
    assert_eq!(published.picture.as_deref(), Some(UPLOADED));
}

#[tokio::test(start_paused = true)]
async fn a_setup_that_does_not_come_in_a_minute_fails_as_the_setup() {
    let it = Fixture::new();
    it.script.world().readiness = Some(AccountSetupReadiness::Publishing);
    it.edit("Alice").await;
    let started = tokio::time::Instant::now();
    assert!(it.submit().await.enter.is_none());
    assert!(started.elapsed() >= SETUP_TIMEOUT);
    assert_eq!(it.view().failure, Some(SignUpFailure::Setup));
    assert_eq!(it.view().phase, SignUpPhase::SetupFailed);
    assert!(it.script.count("readiness") >= 200);
}

#[tokio::test(start_paused = true)]
async fn it_does_not_use_an_address_it_would_not_show() {
    let it = Fixture::new();
    it.script.world().upload_answer = Some("https://127.0.0.1/a.jpg".to_owned());
    it.edit("Alice").await;
    it.set_photo(Some(photo())).await;
    it.submit().await;
    assert_eq!(it.view().failure, Some(SignUpFailure::PhotoUpload));
    assert_eq!(it.script.count("publish_profile"), 0);
}

#[tokio::test(start_paused = true)]
async fn it_creates_nothing_when_the_progress_cannot_be_saved() {
    let it = Fixture::new();
    it.memory.refuse(true);
    it.edit("Alice").await;
    it.submit().await;
    assert_eq!(it.view().failure, Some(SignUpFailure::DraftStorage));
    assert_eq!(it.script.count("create_identity"), 0);
}

#[tokio::test(start_paused = true)]
async fn a_failure_is_of_the_step_it_came_in_and_too_large_is_not_tried_again() {
    use super::submission_failure;
    let other: OpenError = CommandError::RuntimeBusy.into();
    let large: OpenError = too_large().into();
    assert_eq!(
        submission_failure(Some(&other), SignUpPhase::Creating),
        SignUpFailure::Creation
    );
    assert_eq!(
        submission_failure(Some(&other), SignUpPhase::FinishingSetup),
        SignUpFailure::Setup
    );
    assert_eq!(
        submission_failure(Some(&other), SignUpPhase::UploadingPhoto),
        SignUpFailure::PhotoUpload
    );
    assert_eq!(
        submission_failure(Some(&other), SignUpPhase::SavingProfile),
        SignUpFailure::Profile
    );
    assert_eq!(
        submission_failure(Some(&large), SignUpPhase::SavingProfile),
        SignUpFailure::TooLarge
    );

    let it = Fixture::new();
    it.script.world().own_profile = true;
    it.script.fail("publish_profile", 1, false, too_large());
    it.edit("Alice").await;
    it.submit().await;
    let view = it.view();
    assert_eq!(view.failure, Some(SignUpFailure::TooLarge));
    assert!(!view.offers_retry);
    assert_eq!(view.phase, SignUpPhase::ProfileSaveFailed);
}

#[tokio::test(start_paused = true)]
async fn a_failure_to_create_keeps_the_form_and_creates_the_next_time() {
    let it = Fixture::new();
    it.script
        .fail("create_identity", 1, false, CommandError::RuntimeBusy);
    it.edit("Alice").await;
    assert!(it.submit().await.enter.is_none());
    let view = it.view();
    assert_eq!(
        (view.phase, view.failure, view.failures),
        (
            SignUpPhase::CreationFailed,
            Some(SignUpFailure::Creation),
            1
        )
    );
    assert_eq!(view.display_name, "Alice");
    assert!(it.submit().await.enter.is_some());
    assert_eq!(it.script.count("create_identity"), 2);
    assert_eq!(it.script.world().accounts.len(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_failure_of_the_setup_goes_on_with_the_same_identity() {
    let it = Fixture::new();
    it.script
        .fail("readiness", 1, false, CommandError::RuntimeBusy);
    it.edit("Alice").await;
    it.submit().await;
    assert_eq!(it.view().phase, SignUpPhase::SetupFailed);
    assert_eq!(it.view().failure, Some(SignUpFailure::Setup));
    assert!(it.submit().await.enter.is_some());
    assert_eq!(it.script.count("create_identity"), 1);
    assert_eq!(it.script.count("resume_setup"), 1);
}

#[tokio::test(start_paused = true)]
async fn a_failure_to_publish_creates_no_second_identity_and_uploads_nothing_again() {
    let it = Fixture::new();
    it.script
        .fail("publish_profile", 1, false, CommandError::RuntimeBusy);
    it.edit("Alice").await;
    it.set_photo(Some(photo())).await;
    it.submit().await;
    assert_eq!(it.view().failure, Some(SignUpFailure::Profile));
    assert!(it.submit().await.enter.is_some());
    assert_eq!(it.script.count("create_identity"), 1);
    assert_eq!(it.script.count("upload_photo"), 1);
    assert_eq!(it.script.count("publish_profile"), 2);
}

#[tokio::test(start_paused = true)]
async fn a_failed_upload_is_tried_again_or_left_behind_without_the_photo() {
    let it = Fixture::new();
    it.script
        .fail("upload_photo", 2, false, CommandError::RuntimeBusy);
    it.edit("Alice").await;
    it.set_photo(Some(photo())).await;
    it.submit().await;
    assert_eq!(it.view().failure, Some(SignUpFailure::PhotoUpload));
    it.submit().await;
    assert_eq!(it.script.count("upload_photo"), 2);
    it.set_photo(None).await;
    let view = it.view();
    assert_eq!((view.failure, view.phase), (None, SignUpPhase::Editing));
    assert!(it.submit().await.enter.is_some());
    assert_eq!(it.script.count("upload_photo"), 2);
}

#[tokio::test(start_paused = true)]
async fn opening_the_app_that_failed_is_tried_again_without_publishing_or_a_second_note() {
    let it = Fixture::new();
    it.script.world().own_profile = true;
    it.edit("Alice").await;
    let answer = it.send(SignUpCommand::Submit).await;
    assert!(answer.enter.is_some());
    assert!(it.view().busy);
    it.send(SignUpCommand::Entered { entered: false }).await;
    let view = it.view();
    assert_eq!(
        (view.phase, view.failure, view.finished),
        (SignUpPhase::SetupFailed, Some(SignUpFailure::Setup), false)
    );
    assert!(it.saved().is_some());
    assert!(it.submit().await.enter.is_some());
    assert_eq!(it.script.count("publish_profile"), 1);
    assert_eq!(it.script.count("make_note_to_self"), 1);
    assert!(it.saved().is_none());
}

#[tokio::test(start_paused = true)]
async fn cancelling_fails_nothing_and_it_can_go_on() {
    for step in ["list_accounts", "readiness"] {
        let it = Fixture::new();
        let hold = it.script.hold(step);
        it.edit("Alice").await;
        let submitting = it.spawn(SignUpCommand::Submit);
        hold.reached().await;
        it.send(SignUpCommand::Cancel).await;
        hold.release();
        assert!(submitting.await.expect("it ran").enter.is_none());
        let view = it.view();
        assert_eq!(
            (view.phase, view.failure),
            (SignUpPhase::Editing, None),
            "{step}"
        );
        let created = usize::from(step == "readiness");
        assert_eq!(it.script.count("create_identity"), created);
        assert!(it.submit().await.enter.is_some());
        assert_eq!(it.script.count("create_identity"), 1);
    }
}

#[tokio::test(start_paused = true)]
async fn the_journal_is_written_a_moment_after_the_last_edit_once_the_form_was_submitted() {
    let it = Fixture::new();
    it.edit("Alice").await;
    tokio::time::sleep(SAVE_DELAY * 2).await;
    assert!(it.saved().is_none());
    it.script
        .fail("create_identity", 1, false, CommandError::RuntimeBusy);
    it.submit().await;
    it.edit("Alicia").await;
    tokio::time::sleep(SAVE_DELAY / 2).await;
    it.edit("Alicia B").await;
    tokio::time::sleep(SAVE_DELAY / 2).await;
    assert_eq!(it.saved().expect("kept").display_name, "Alice");
    tokio::time::sleep(SAVE_DELAY).await;
    assert_eq!(it.saved().expect("kept").display_name, "Alicia B");
}

#[tokio::test(start_paused = true)]
async fn a_photo_that_cannot_be_kept_leaves_the_one_before_and_a_new_one_forgets_the_upload() {
    let it = Fixture::new();
    it.script
        .fail("create_identity", 1, false, CommandError::RuntimeBusy);
    it.edit("Alice").await;
    it.set_photo(Some(photo())).await;
    it.submit().await;
    let before = it.view().photo;
    it.memory.refuse(true);
    let other = ProfilePhoto {
        data: "BAUG".to_owned(),
        ..photo()
    };
    assert!(!it.set_photo(Some(other.clone())).await);
    assert_eq!(it.view().photo, before);
    assert!(it.sign_up.photo() == Some(photo()));
    it.memory.refuse(false);

    let it = Fixture::new();
    it.script
        .fail("publish_profile", 1, false, CommandError::RuntimeBusy);
    it.edit("Alice").await;
    it.set_photo(Some(photo())).await;
    it.submit().await;
    assert_eq!(
        it.saved().expect("kept").uploaded_photo_url.as_deref(),
        Some(UPLOADED)
    );
    it.set_photo(Some(other)).await;
    assert_eq!(it.saved().expect("kept").uploaded_photo_url, None);
}

#[tokio::test(start_paused = true)]
async fn it_goes_on_after_a_restart_with_the_account_and_the_uploaded_photo() {
    let it = Fixture::new();
    it.script
        .fail("publish_profile", 1, false, CommandError::RuntimeBusy);
    it.edit("Alice").await;
    it.set_photo(Some(photo())).await;
    it.submit().await;
    let account = it.script.world().accounts[0].account_id_hex.clone();

    let again = it.restarted();
    let view = again.restore().await;
    assert!(view.presents);
    assert_eq!(view.display_name, "Alice");
    assert_eq!(view.held.as_deref(), Some(account.as_str()));
    assert!(view.photo.is_some());
    assert!(again.submit().await.enter.is_some());
    assert_eq!(again.script.count("create_identity"), 1);
    assert_eq!(again.script.count("upload_photo"), 1);
    assert_eq!(again.view().held, None);
}

#[tokio::test(start_paused = true)]
async fn what_was_changed_after_it_was_complete_is_published() {
    let it = Fixture::new();
    it.edit("Alice").await;
    assert!(it.send(SignUpCommand::Submit).await.enter.is_some());
    it.send(SignUpCommand::Entered { entered: false }).await;
    it.edit("Alicia").await;
    it.submit().await;
    let published: UserProfile =
        serde_json::from_str(&it.script.args("publish_profile")[0]).expect("a profile");
    assert_eq!(published.name.as_deref(), Some("Alicia"));
}

#[tokio::test(start_paused = true)]
async fn a_journal_of_a_version_with_an_about_is_read_and_the_about_published_stays() {
    let it = Fixture::new();
    it.script.add_account(&"a".repeat(64));
    let mut published = profile("Old");
    published.about = Some("Hello".to_owned());
    it.script.world().profiles.insert("a".repeat(64), published);
    it.memory.set_text(Some(&format!(
        r#"{{"version":1,"id":"j","revision":3,"displayName":"Alice","about":"Hello","photo":null,
        "uploadedPhotoUrl":null,"accountRef":"{a}","accountIdHex":"{a}","baselineAccountIds":[],"stage":"setup"}}"#,
        a = "a".repeat(64)
    )));
    let view = it.restore().await;
    assert!(!view.restoration_blocked);
    it.submit().await;
    let published: UserProfile =
        serde_json::from_str(&it.script.args("publish_profile")[0]).expect("a profile");
    assert_eq!(
        (published.name.as_deref(), published.about.as_deref()),
        (Some("Alice"), Some("Hello"))
    );
}

#[tokio::test(start_paused = true)]
async fn an_account_whose_creation_was_not_answered_is_not_taken_for_its_own() {
    let it = Fixture::new();
    it.script
        .fail("create_identity", 1, true, CommandError::RuntimeBusy);
    it.edit("Alice").await;
    it.submit().await;
    assert_eq!(it.view().failure, Some(SignUpFailure::Creation));
    it.submit().await;
    let view = it.view();
    assert!(view.restoration_blocked);
    assert_eq!(view.failure, Some(SignUpFailure::Restore));
    assert_eq!(it.script.count("create_identity"), 1);
}

#[tokio::test(start_paused = true)]
async fn starting_over_removes_only_the_unfinished_account_and_a_failed_one_keeps_everything() {
    let it = Fixture::new();
    it.script.add_account(&"1".repeat(64));
    it.script
        .fail("publish_profile", 1, false, CommandError::RuntimeBusy);
    it.edit("Alice").await;
    it.set_photo(Some(photo())).await;
    it.submit().await;
    let made = it.script.world().accounts[1].account_id_hex.clone();
    it.script
        .fail("remove_account", 1, false, CommandError::RuntimeBusy);
    assert!(!it.send(SignUpCommand::StartOver).await.done);
    let view = it.view();
    assert_eq!(view.failure, Some(SignUpFailure::Restart));
    assert_eq!(view.display_name, "Alice");
    assert_eq!(it.saved().expect("kept").stage, SignUpStage::Resetting);
    assert!(view.reset_pending);
    assert!(it.send(SignUpCommand::StartOver).await.done);
    assert_eq!(it.script.args("remove_account"), vec![made.clone(), made]);
    let view = it.view();
    assert_eq!(
        (view.display_name.as_str(), view.photo, view.held),
        ("", None, None)
    );
    assert!(it.saved().is_none());
    assert_eq!(it.script.world().accounts.len(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_start_over_is_finished_when_the_form_opens_again_and_one_that_failed_waits() {
    let it = Fixture::new();
    it.script.world().own_profile = true;
    it.script
        .fail("publish_profile", 1, false, CommandError::RuntimeBusy);
    it.edit("Alice").await;
    it.submit().await;
    it.script
        .fail("list_accounts", 1, false, CommandError::RuntimeBusy);
    it.send(SignUpCommand::StartOver).await;
    let again = it.restarted();
    again.restore().await;
    assert!(again.view().reset_pending);
    again
        .script
        .fail("list_accounts", 1, false, CommandError::RuntimeBusy);
    assert!(!again.send(SignUpCommand::Prepare).await.done);
    assert_eq!(again.view().failure, Some(SignUpFailure::Restart));
    // A failed one waits for the user.
    again.send(SignUpCommand::Prepare).await;
    assert_eq!(again.script.count("remove_account"), 0);
    assert!(again.send(SignUpCommand::StartOver).await.done);
    assert!(again.script.world().accounts.is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_form_that_was_not_submitted_is_forgotten_when_closed_and_one_that_failed_is_kept() {
    let it = Fixture::new();
    it.edit("Alice").await;
    it.send(SignUpCommand::Close).await;
    assert_eq!(it.view().display_name, "");
    it.script
        .fail("create_identity", 1, false, CommandError::RuntimeBusy);
    it.edit("Alice").await;
    it.submit().await;
    it.send(SignUpCommand::Close).await;
    assert_eq!(it.view().display_name, "Alice");
}

#[tokio::test(start_paused = true)]
async fn a_published_sign_up_cut_short_is_finished_at_the_start_with_its_note() {
    let it = Fixture::new();
    it.script
        .fail("make_note_to_self", 1, false, CommandError::RuntimeBusy);
    it.script.world().own_profile = true;
    it.edit("Alice").await;
    it.submit().await;
    assert_eq!(it.saved().expect("kept").stage, SignUpStage::Publishing);

    let again = it.restarted();
    let view = again.restore().await;
    assert!(!view.presents);
    assert_eq!(view.held, None);
    assert!(again.saved().is_none());
    assert_eq!(again.script.count("make_note_to_self"), 2);
}

#[tokio::test(start_paused = true)]
async fn a_note_that_cannot_be_made_at_the_start_leaves_the_form_whose_continue_makes_it() {
    let it = Fixture::new();
    it.script
        .fail("make_note_to_self", 2, false, CommandError::RuntimeBusy);
    it.script.world().own_profile = true;
    it.edit("Alice").await;
    it.submit().await;

    let again = it.restarted();
    let view = again.restore().await;
    assert!(view.presents);
    assert!(view.held.is_some());
    assert!(again.submit().await.enter.is_some());
    assert_eq!(again.script.count("make_note_to_self"), 3);
    assert_eq!(again.script.count("publish_profile"), 1);
}

#[tokio::test(start_paused = true)]
async fn a_journal_that_cannot_be_read_blocks_only_discarding_goes_on() {
    let it = Fixture::new();
    it.memory.set_text(Some("{"));
    let view = it.restore().await;
    assert!(view.restoration_blocked && view.presents);
    assert_eq!(view.failure, Some(SignUpFailure::Restore));
    it.edit("Alice").await;
    assert!(it.submit().await.enter.is_none());
    assert_eq!(it.memory.text().as_deref(), Some("{"));
    assert!(it.send(SignUpCommand::Discard).await.done);
    assert!(!it.view().restoration_blocked);
    assert!(it.memory.text().is_none());
}

#[tokio::test(start_paused = true)]
async fn a_journal_whose_account_is_gone_holds_back_only_its_account_and_is_read_again_when_asked()
{
    let it = Fixture::new();
    it.memory.set_text(Some(&format!(
        r#"{{"version":1,"id":"j","revision":3,"displayName":"Alice","photo":null,"uploadedPhotoUrl":null,
        "accountRef":"{a}","accountIdHex":"{a}","baselineAccountIds":[],"stage":"setup"}}"#,
        a = "c".repeat(64)
    )));
    let view = it.restore().await;
    assert!(view.restoration_blocked);
    assert_eq!(view.held.as_deref(), Some("c".repeat(64).as_str()));
    it.script.add_account(&"c".repeat(64));
    assert!(it.send(SignUpCommand::RetryRestoration).await.done);
    let view = it.view();
    assert!(!view.restoration_blocked);
    assert_eq!(view.display_name, "Alice");
}

#[tokio::test(start_paused = true)]
async fn a_transient_error_leaves_the_journal_to_the_next_read() {
    let it = Fixture::new();
    it.script
        .fail("list_accounts", 1, false, CommandError::RuntimeBusy);
    it.script
        .fail("create_identity", 1, false, CommandError::RuntimeBusy);
    it.edit("Alice").await;
    it.submit().await;
    let again = it.restarted();
    again.script.fail(
        "list_accounts",
        1,
        false,
        CommandError::StorageBusy {
            details: String::new(),
        },
    );
    assert!(again.sign_up.restore(&*again.script).await.is_err());
    assert!(!again.sign_up.restored());
    let view = again.restore().await;
    assert!(!view.restoration_blocked);
    assert!(view.presents);
}

#[tokio::test(start_paused = true)]
async fn an_invite_is_kept_before_anything_is_submitted_and_over_a_restart() {
    let invite = SignUpInvite {
        npub: "npub1inviter".to_owned(),
        token: "secret".to_owned(),
    };
    let it = Fixture::new();
    it.edit("Alice").await;
    it.send(SignUpCommand::HoldInvite {
        invite: invite.clone(),
    })
    .await;
    let saved = it.saved().expect("kept for the invite");
    assert!(saved.invite == Some(invite.clone()));
    assert_eq!(saved.display_name, "Alice");
    let again = it.restarted();
    let view = again.restore().await;
    assert!(view.invite == Some(invite.clone()));
    assert_eq!(view.display_name, "Alice");
    // Its chat was opened before anything was submitted: the form goes with it.
    again.send(SignUpCommand::DropInvite).await;
    assert!(again.saved().is_none());
    assert_eq!(again.view().invite, None);
    assert_eq!(again.view().display_name, "Alice");
}

#[tokio::test(start_paused = true)]
async fn the_invite_stays_with_the_sign_up_and_when_the_user_starts_over() {
    let invite = SignUpInvite {
        npub: "npub1inviter".to_owned(),
        token: "secret".to_owned(),
    };
    let it = Fixture::new();
    it.send(SignUpCommand::HoldInvite {
        invite: invite.clone(),
    })
    .await;
    it.script
        .fail("publish_profile", 1, false, CommandError::RuntimeBusy);
    it.script.world().own_profile = true;
    it.edit("Alice").await;
    it.submit().await;
    it.send(SignUpCommand::StartOver).await;
    assert!(it.view().invite == Some(invite.clone()));
    it.edit("Alice").await;
    it.submit().await;
    assert!(it.view().invite == Some(invite.clone()));
    it.send(SignUpCommand::DropInvite).await;
    assert_eq!(it.view().invite, None);
}

#[tokio::test(start_paused = true)]
async fn the_invite_of_a_sign_up_an_earlier_run_finished_still_leads_to_the_chat() {
    let invite = SignUpInvite {
        npub: "npub1inviter".to_owned(),
        token: "secret".to_owned(),
    };
    let it = Fixture::new();
    it.send(SignUpCommand::HoldInvite {
        invite: invite.clone(),
    })
    .await;
    it.edit("Alice").await;
    // The app stopped before it was opened with the account.
    assert!(it.send(SignUpCommand::Submit).await.enter.is_some());
    let again = it.restarted();
    let view = again.restore().await;
    assert!(!view.presents);
    assert!(view.invite == Some(invite));
    again.send(SignUpCommand::DropInvite).await;
    assert_eq!(again.view().invite, None);
}
