// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/AppLockTests.swift; what comes after the last of
// its tests is ours.

use std::sync::atomic::{AtomicUsize, Ordering};

use async_trait::async_trait;
use tokio::sync::Notify;

use super::*;
use crate::ports::platform::{Biometry, LockCapability};

/// How the device's owner answers the system's prompt.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Owner {
    Confirms,
    Cancels,
    /// Confirms once `System::release` is told.
    Waits,
}

/// A device, and what the lock asked of it.
struct System {
    owner: Mutex<Owner>,
    /// Whether it can authenticate anybody; `None`: it does not say.
    available: Mutex<Option<bool>>,
    asked: AtomicUsize,
    reasons: Mutex<Vec<String>>,
    privacy: Mutex<Vec<ScreenPrivacy>>,
    release: Notify,
}

impl System {
    fn asked(&self) -> usize {
        self.asked.load(Ordering::SeqCst)
    }

    fn owner(&self, owner: Owner) {
        *self.owner.lock().expect("owner") = owner;
    }

    fn told(&self) -> Vec<ScreenPrivacy> {
        self.privacy.lock().expect("privacy").clone()
    }
}

#[async_trait]
impl OwnerAuth for System {
    async fn capability(&self) -> Option<LockCapability> {
        let available = (*self.available.lock().expect("available"))?;
        Some(LockCapability {
            available,
            biometry: Biometry::None,
        })
    }

    async fn authenticate(&self, reason: String) -> bool {
        self.asked.fetch_add(1, Ordering::SeqCst);
        self.reasons.lock().expect("reasons").push(reason);
        let owner = *self.owner.lock().expect("owner");
        if owner == Owner::Waits {
            self.release.notified().await;
        }
        owner != Owner::Cancels
    }

    async fn set_privacy(&self, privacy: ScreenPrivacy) -> bool {
        self.privacy.lock().expect("privacy").push(privacy);
        true
    }

    async fn release_cover(&self, _: u32) {}
}

struct Kit {
    lock: Arc<AppLock>,
    system: Arc<System>,
    told: Arc<Mutex<Vec<AppLockState>>>,
    folder: tempfile::TempDir,
    now: Mutex<f64>,
}

impl Kit {
    fn state(&self) -> AppLockState {
        self.lock.state()
    }

    fn shield(&self) -> Shield {
        self.state().shield
    }

    fn advance(&self, seconds: f64) {
        *self.now.lock().expect("now") += seconds * 1000.0;
    }

    async fn scene(&self, phase: ScenePhase) {
        let change = SceneChange {
            phase,
            at_ms: *self.now.lock().expect("now"),
            cover: 0,
        };
        self.lock.scene_changed(change).await.expect("the work");
    }

    async fn active(&self) {
        self.scene(ScenePhase::Active).await;
    }

    async fn inactive(&self) {
        self.scene(ScenePhase::Inactive).await;
    }

    async fn background(&self) {
        self.scene(ScenePhase::Background).await;
    }

    /// A page is there, and the prompt that started with it is over.
    async fn open(&self) {
        let (_, prompt) = self.lock.opened("Unlock peoples.chat".to_owned()).await;
        if let Some(prompt) = prompt {
            prompt.await.expect("the prompt");
        }
    }

    /// The lock of the next launch on this device.
    fn launched_again(&self) -> Arc<AppLock> {
        AppLock::new(
            Some(self.folder.path()),
            self.system.clone(),
            Arc::new(|_: CoreEvent| {}),
        )
    }
}

/// A device whose owner confirms, with the lock's choices as `choose` leaves them.
fn kit_with(choose: impl FnOnce(&mut LockSettings)) -> Kit {
    let folder = tempfile::tempdir().expect("folder");
    let store = SettingsStore::in_folder(Some(folder.path()));
    store.change_lock(choose).expect("written");
    let system = Arc::new(System {
        owner: Mutex::new(Owner::Confirms),
        available: Mutex::new(Some(true)),
        asked: AtomicUsize::new(0),
        reasons: Mutex::default(),
        privacy: Mutex::default(),
        release: Notify::new(),
    });
    let told = Arc::new(Mutex::new(Vec::new()));
    let heard = Arc::clone(&told);
    let events = Arc::new(move |event: CoreEvent| {
        if let CoreEvent::AppLockChanged(changed) = event {
            heard.lock().expect("told").push(changed.state);
        }
    });
    Kit {
        lock: AppLock::new(Some(folder.path()), system.clone(), events),
        system,
        told,
        folder,
        now: Mutex::new(1_000_000_000_000.0),
    }
}

fn kit() -> Kit {
    kit_with(|_| {})
}

/// The lock is on at the launch.
fn enabled() -> Kit {
    kit_with(|settings| settings.enabled = true)
}

/// The lock was turned on by the owner, and whoever answers its prompt from now on is somebody else.
async fn unlocked_with(grace_seconds: u32) -> Kit {
    let kit = kit_with(|settings| settings.grace_seconds = grace_seconds);
    kit.open().await;
    kit.lock.set_enabled(true).await.expect("on");
    kit.system.asked.store(0, Ordering::SeqCst);
    kit.system.owner(Owner::Cancels);
    kit
}

async fn unlocked() -> Kit {
    unlocked_with(0).await
}

#[tokio::test]
async fn it_starts_disabled_unlocked_and_hidden() {
    let kit = kit();
    let state = kit.state();
    assert!(!state.enabled && !state.locked && state.active);
    assert_eq!(state.shield, Shield::Hidden);
    // On until turned off, as m-privacy draws it.
    assert!(state.hide_content);
}

#[tokio::test]
async fn it_is_locked_at_a_cold_launch_when_enabled() {
    let kit = enabled();
    assert!(kit.state().locked);
    assert_eq!(kit.shield(), Shield::Locked);
}

#[tokio::test]
async fn it_is_enabled_only_by_somebody_who_can_prove_to_be_the_owner() {
    let kit = kit();
    kit.system.owner(Owner::Cancels);
    assert!(!kit.lock.set_enabled(true).await.expect("asked").enabled);
    assert!(!kit.launched_again().state().enabled);
    // Where nobody can be proven it cannot be turned on: it could not be turned off by its owner alone.
    *kit.system.available.lock().expect("available") = Some(false);
    assert!(!kit.lock.set_enabled(true).await.expect("asked").enabled);
    assert_eq!(kit.system.asked(), 2);
}

#[tokio::test]
async fn it_stays_enabled_after_that_and_the_next_launch_is_locked() {
    let kit = kit();
    let state = kit.lock.set_enabled(true).await.expect("on");
    assert!(state.enabled && !state.locked);
    let next = kit.launched_again().state();
    assert!(next.enabled && next.locked);
}

#[tokio::test]
async fn it_locks_at_once_on_the_return_when_there_is_no_grace() {
    let kit = unlocked().await;
    kit.inactive().await;
    kit.background().await;
    kit.active().await;
    assert_eq!(kit.shield(), Shield::Locked);
}

#[tokio::test]
async fn it_stays_unlocked_within_the_grace_period() {
    let kit = unlocked_with(60).await;
    kit.background().await;
    kit.advance(30.0);
    kit.active().await;
    assert!(!kit.state().locked);
    assert_eq!(kit.shield(), Shield::Hidden);
}

#[tokio::test]
async fn it_starts_the_grace_period_afresh_with_each_return() {
    let kit = unlocked_with(60).await;
    for _ in 0..2 {
        kit.background().await;
        kit.advance(45.0);
        kit.active().await;
    }
    assert!(!kit.state().locked);
}

#[tokio::test]
async fn it_locks_after_60_and_after_61_of_60_seconds() {
    for seconds in [60.0, 61.0] {
        let kit = unlocked_with(60).await;
        kit.background().await;
        kit.advance(seconds);
        kit.active().await;
        assert!(kit.state().locked, "{seconds}");
    }
}

#[tokio::test]
async fn it_counts_from_the_earliest_background_also_when_the_app_switcher_is_looked_at() {
    let kit = unlocked_with(60).await;
    kit.background().await;
    kit.advance(30.0);
    kit.inactive().await;
    kit.advance(20.0);
    kit.background().await;
    kit.advance(20.0);
    kit.active().await;
    assert!(kit.state().locked);
}

#[tokio::test]
async fn it_covers_an_inactive_app_without_locking_it() {
    let kit = unlocked().await;
    kit.inactive().await;
    assert_eq!(kit.shield(), Shield::Cover);
    kit.active().await;
    assert!(!kit.state().locked);
    assert_eq!(kit.shield(), Shield::Hidden);
}

#[tokio::test]
async fn it_covers_nothing_when_disabled() {
    let kit = kit();
    kit.inactive().await;
    assert_eq!(kit.shield(), Shield::Hidden);
    kit.background().await;
    kit.advance(3600.0);
    kit.active().await;
    assert_eq!(kit.shield(), Shield::Hidden);
}

#[tokio::test]
async fn it_is_unlocked_by_the_owner_and_not_locked_again_by_the_return_to_the_app() {
    let kit = enabled();
    assert!(!kit.lock.request_unlock().await.locked);
    // The system's prompt had made the app inactive.
    kit.inactive().await;
    kit.active().await;
    assert_eq!(kit.shield(), Shield::Hidden);
}

#[tokio::test]
async fn it_stays_locked_when_the_owner_is_not_proven() {
    let kit = enabled();
    kit.system.owner(Owner::Cancels);
    let state = kit.lock.request_unlock().await;
    assert!(state.locked && !state.authenticating);
}

#[tokio::test]
async fn it_opens_where_nobody_can_be_proven_as_the_owner_would_be_locked_out_for_good() {
    let kit = enabled();
    kit.system.owner(Owner::Cancels);
    *kit.system.available.lock().expect("available") = Some(false);
    assert!(!kit.lock.request_unlock().await.locked);
    assert_eq!(kit.system.asked(), 0);
}

#[tokio::test]
async fn it_is_disabled_with_the_locked_state_by_the_owner_only() {
    let kit = enabled();
    kit.system.owner(Owner::Cancels);
    let state = kit.lock.set_enabled(false).await.expect("asked");
    assert!(state.enabled && state.locked);
    kit.system.owner(Owner::Confirms);
    let state = kit.lock.set_enabled(false).await.expect("off");
    assert!(!state.enabled && !state.locked);
    assert!(!kit.launched_again().state().enabled);
}

#[tokio::test]
async fn it_is_disabled_by_anybody_where_nobody_can_be_proven() {
    let kit = enabled();
    kit.system.owner(Owner::Cancels);
    *kit.system.available.lock().expect("available") = Some(false);
    assert!(!kit.lock.set_enabled(false).await.expect("off").enabled);
    assert_eq!(kit.system.asked(), 0);
}

#[tokio::test]
async fn it_is_reset_with_the_apps_data_without_asking() {
    let kit = kit_with(|settings| {
        *settings = LockSettings {
            enabled: true,
            grace_seconds: 300,
            hide_content: false,
        };
    });
    SettingsStore::in_folder(Some(kit.folder.path()))
        .clear()
        .expect("cleared");
    kit.lock.reset().await;
    let state = kit.state();
    assert!(!state.enabled && !state.locked && state.hide_content);
    assert_eq!(state.grace_seconds, 0);
    assert_eq!(kit.system.asked(), 0);
}

#[tokio::test]
async fn it_remembers_the_grace_period() {
    let kit = unlocked().await;
    kit.system.owner(Owner::Confirms);
    assert_eq!(
        kit.lock.set_grace(300).await.expect("set").grace_seconds,
        300
    );
    assert_eq!(kit.launched_again().state().grace_seconds, 300);
}

#[tokio::test]
async fn it_gets_a_longer_grace_period_only_from_the_owner_and_a_shorter_one_from_anybody() {
    let kit = unlocked_with(60).await;
    assert_eq!(
        kit.lock.set_grace(900).await.expect("asked").grace_seconds,
        60
    );
    assert_eq!(kit.system.asked(), 1);
    assert_eq!(kit.lock.set_grace(0).await.expect("set").grace_seconds, 0);
    assert_eq!(kit.system.asked(), 1);
    // Where nobody can be proven, a longer one is anybody's too.
    *kit.system.available.lock().expect("available") = Some(false);
    assert_eq!(
        kit.lock.set_grace(900).await.expect("set").grace_seconds,
        900
    );
    assert_eq!(kit.system.asked(), 1);
}

#[tokio::test]
async fn it_refuses_a_grace_period_that_is_none_of_the_choices() {
    let kit = unlocked().await;
    let refused = kit.lock.set_grace(45).await.expect_err("refused");
    assert_eq!(refused.code, LockErrorCode::UnknownGrace);
    assert_eq!(kit.state().grace_seconds, 0);
    assert_eq!(kit.system.asked(), 0);
}

#[tokio::test]
async fn it_locks_when_the_clock_was_set_back_while_the_app_was_away() {
    let kit = unlocked_with(900).await;
    kit.background().await;
    kit.advance(-3600.0);
    kit.active().await;
    assert!(kit.state().locked);
}

#[tokio::test]
async fn it_stays_locked_when_the_phone_does_not_answer_what_it_can_do() {
    let kit = enabled();
    kit.system.owner(Owner::Cancels);
    *kit.system.available.lock().expect("available") = None;
    assert!(kit.lock.request_unlock().await.locked);
    // It was asked: a phone that does not answer is not taken for one that cannot.
    assert_eq!(kit.system.asked(), 1);
}

#[tokio::test]
async fn it_stays_locked_when_the_prompt_fails_and_can_be_asked_again() {
    let kit = enabled();
    kit.system.owner(Owner::Cancels);
    let state = kit.lock.request_unlock().await;
    assert!(state.locked && !state.authenticating);
    kit.system.owner(Owner::Confirms);
    assert!(!kit.lock.request_unlock().await.locked);
}

#[tokio::test]
async fn it_asks_one_question_at_a_time() {
    let kit = enabled();
    kit.system.owner(Owner::Waits);
    let lock = Arc::clone(&kit.lock);
    let unlocking = tokio::spawn(async move { lock.request_unlock().await });
    while kit.system.asked() == 0 {
        tokio::task::yield_now().await;
    }
    assert!(kit.state().authenticating);
    // Whatever else is asked meanwhile changes nothing, and asks nobody.
    assert!(kit.lock.request_unlock().await.locked);
    assert!(kit.lock.set_enabled(false).await.expect("asked").enabled);
    assert_eq!(
        kit.lock.set_grace(60).await.expect("asked").grace_seconds,
        0
    );
    kit.system.release.notify_one();
    let state = unlocking.await.expect("unlocked");
    assert!(!state.locked && state.enabled && !state.authenticating);
    assert_eq!(kit.system.asked(), 1);
}

#[tokio::test]
async fn the_prompt_comes_by_itself_at_launch_and_on_the_return_and_after_a_cancel_only_when_asked_for()
 {
    let kit = enabled();
    kit.system.owner(Owner::Cancels);
    kit.open().await;
    assert_eq!(kit.system.asked(), 1);
    assert_eq!(
        *kit.system.reasons.lock().expect("reasons"),
        ["Unlock peoples.chat"]
    );
    // Closing the system's own prompt makes the app active again.
    kit.inactive().await;
    kit.active().await;
    assert_eq!(kit.system.asked(), 1);
    kit.lock.request_unlock().await;
    assert_eq!(kit.system.asked(), 2);
    kit.background().await;
    kit.active().await;
    assert_eq!(kit.system.asked(), 3);
}

#[tokio::test]
async fn the_prompt_waits_for_a_page_to_say_its_words() {
    let kit = enabled();
    kit.background().await;
    kit.active().await;
    assert_eq!(kit.system.asked(), 0);
    kit.open().await;
    assert_eq!(kit.system.asked(), 1);
    assert!(!kit.state().locked);
}

#[tokio::test]
async fn the_prompt_does_not_lock_the_app_it_unlocked_when_it_sent_the_app_to_the_background() {
    let kit = enabled();
    kit.system.owner(Owner::Waits);
    let lock = Arc::clone(&kit.lock);
    let unlocking = tokio::spawn(async move { lock.request_unlock().await });
    while kit.system.asked() == 0 {
        tokio::task::yield_now().await;
    }
    kit.background().await;
    kit.system.release.notify_one();
    unlocking.await.expect("unlocked");
    kit.active().await;
    assert!(!kit.state().locked);
    assert_eq!(kit.system.asked(), 1);
}

#[tokio::test]
async fn the_prompt_is_not_shown_when_the_app_is_not_locked() {
    let kit = kit();
    kit.open().await;
    assert_eq!(kit.system.asked(), 0);
}

#[tokio::test]
async fn what_is_kept_from_sight_is_told_to_the_system_at_the_start_and_with_every_change() {
    let kit = kit();
    kit.open().await;
    let privacy = |hide_content, lock, locked| ScreenPrivacy {
        hide_content,
        lock,
        locked,
    };
    assert_eq!(kit.system.told(), [privacy(true, false, false)]);
    kit.lock.set_hide_content(false).await.expect("set");
    kit.lock.set_enabled(true).await.expect("on");
    kit.background().await;
    kit.active().await;
    // The prompt of the return, which the owner confirms.
    kit.lock.request_unlock().await;
    kit.lock.set_enabled(false).await.expect("off");
    let told = [
        privacy(true, false, false),
        privacy(false, false, false),
        privacy(false, true, false),
        privacy(false, true, true),
        privacy(false, true, false),
        privacy(false, false, false),
    ];
    assert_eq!(kit.system.told(), told);
    // A page that is there again is told again, whatever was told before.
    kit.open().await;
    assert_eq!(kit.system.told().len(), told.len() + 1);
}

#[tokio::test]
async fn hiding_the_content_is_on_at_first_and_remembered_when_turned_off_and_on_again() {
    let kit = kit();
    assert!(kit.state().hide_content);
    assert!(
        !kit.lock
            .set_hide_content(false)
            .await
            .expect("set")
            .hide_content
    );
    assert!(!kit.launched_again().state().hide_content);
    assert!(
        kit.lock
            .set_hide_content(true)
            .await
            .expect("set")
            .hide_content
    );
    assert!(kit.launched_again().state().hide_content);
}

/// #1019, docs/device-linking-protocol.md 6.6 item 4.
#[tokio::test]
async fn a_screen_that_hides_itself_keeps_the_content_from_sight_until_the_last_such_screen_is_gone()
 {
    let kit = kit_with(|settings| settings.hide_content = false);
    kit.open().await;
    let first = kit.lock.hide_while_shown().await;
    let second = kit.lock.hide_while_shown().await;
    assert_ne!(first, second);
    kit.lock.show_again(first).await;
    // Twice the same answer changes nothing.
    kit.lock.show_again(first).await;
    let hidden: Vec<_> = kit
        .system
        .told()
        .iter()
        .map(|privacy| privacy.hide_content)
        .collect();
    assert_eq!(hidden, [false, true]);
    kit.lock.show_again(second).await;
    assert_eq!(
        kit.system.told().last().map(|told| told.hide_content),
        Some(false)
    );
    // The setting itself did not change.
    assert!(!kit.state().hide_content);
    assert!(kit.told.lock().expect("told").is_empty());
}

#[tokio::test]
async fn a_screen_that_hides_itself_tells_the_system_nothing_when_the_setting_hides_the_content_anyway()
 {
    let kit = kit();
    kit.open().await;
    let hider = kit.lock.hide_while_shown().await;
    kit.lock.show_again(hider).await;
    assert_eq!(kit.system.told().len(), 1);
}

/// 0.1.16 kept the lock's choices in the web view's storage (docs/core-split/README.md, C9).
#[tokio::test]
async fn a_lock_that_the_web_view_kept_on_is_on_and_locked_once_it_is_taken_over() {
    let kit = kit();
    kit.system.owner(Owner::Cancels);
    kit.open().await;
    assert_eq!(kit.shield(), Shield::Hidden);
    let entry = |key: &str, value: &str| crate::session::settings::WebStorageEntry {
        key: key.to_owned(),
        value: value.to_owned(),
    };
    let kept = [
        entry("marmot.appLock.enabled", "true"),
        entry("marmot.appLock.gracePeriod", "300"),
        entry("marmot.blockScreenshots", "false"),
    ];
    let taken = SettingsStore::in_folder(Some(kit.folder.path()))
        .import(&kept)
        .expect("taken");
    assert_eq!(taken.len(), 3);
    let prompt = kit.lock.imported().await.expect("a prompt");
    prompt.await.expect("the prompt");
    let state = kit.state();
    assert!(state.enabled && state.locked && !state.hide_content);
    assert_eq!((state.grace_seconds, state.shield), (300, Shield::Locked));
    // The owner was asked for, as at a launch.
    assert_eq!(kit.system.asked(), 1);
    // Taken over again, as after a page that closed before it deleted its keys: it stays as it is.
    assert!(kit.lock.imported().await.is_none());
    assert_eq!(kit.system.asked(), 1);
}

#[tokio::test]
async fn a_choice_that_cannot_be_written_is_not_taken() {
    let system = kit().system;
    let lock = AppLock::new(None, system.clone(), Arc::new(|_: CoreEvent| {}));
    assert_eq!(lock.set_enabled(true).await, Err(NOT_SAVED));
    assert_eq!(lock.set_hide_content(false).await, Err(NOT_SAVED));
    let state = lock.state();
    assert!(!state.enabled && state.hide_content);
}

#[tokio::test]
async fn the_page_is_told_each_change_in_its_order_with_what_is_over_the_app() {
    let kit = unlocked().await;
    kit.told.lock().expect("told").clear();
    kit.inactive().await;
    kit.background().await;
    kit.active().await;
    let told: Vec<_> = kit
        .told
        .lock()
        .expect("told")
        .iter()
        .map(|state| (state.shield, state.authenticating))
        .collect();
    let revisions: Vec<_> = kit
        .told
        .lock()
        .expect("told")
        .iter()
        .map(|state| state.revision)
        .collect();
    let first = revisions[0];
    assert_eq!(revisions, [first, first + 1, first + 2, first + 3]);
    assert_eq!(kit.state().revision, first + 3);
    // Covered; locked and active at once; then the prompt, which somebody else answers.
    assert_eq!(
        told,
        [
            (Shield::Cover, false),
            (Shield::Locked, false),
            (Shield::Locked, true),
            (Shield::Locked, false),
        ]
    );
}
