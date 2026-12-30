// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppLock.swift and whitenoise_iosApp.swift
// (handleScenePhase), with AppState.swift (blockScreenshots)
//! The app lock: whether it is on, how long the app may be away, whether the app is locked or covered, and what the
//! system is to keep from sight. It only hides the screens: the runtime suspends and resumes on its own.
//!
//! The system tells the core of the app coming and going (`Core::scene_changed`), and the lock decides from that
//! here, where a page cannot be asked to leave it out. The page draws `AppLockState` and sends what the user asks
//! for (`api::lock`). Its three choices are in the device's settings file (`session::settings`).

use std::{
    collections::BTreeSet,
    path::Path,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use serde::{Deserialize, Serialize};
use specta::Type;
use tokio::task::JoinHandle;

use super::settings::{GRACE_PERIODS, LockSettings, SettingsStore};
use crate::{
    executor,
    ports::{
        CoreEvent, EventSink, OwnerAuth,
        platform::{SceneChange, ScenePhase, ScreenPrivacy},
    },
};

/// What is over the app: nothing; the cover, which hides the screens while the app is not in use; or the lock screen,
/// which asks for the owner too.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Shield {
    Hidden,
    Cover,
    Locked,
}

/// The lock as the page draws it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AppLockState {
    pub enabled: bool,
    /// How long the app may stay unlocked after it was left: one of `GRACE_PERIODS`.
    pub grace_seconds: u32,
    pub locked: bool,
    /// The owner is being asked. Nothing else is asked meanwhile.
    pub authenticating: bool,
    /// The app is in use, as the system says.
    pub active: bool,
    /// The setting: the screens are kept out of the app switcher and of recordings.
    pub hide_content: bool,
    pub shield: Shield,
    /// Counts the changes. An answer and `appLockChanged` reach a page by different ways: of two states it draws
    /// the one with the higher number.
    pub revision: u32,
}

/// The lock changed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AppLockChanged {
    pub state: AppLockState,
}

/// Why a choice of the lock's was not taken.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LockErrorCode {
    /// The time is none the app may stay unlocked for. Nothing changed.
    UnknownGrace,
    /// The choice could not be written. Nothing changed.
    NotSaved,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct LockError {
    pub code: LockErrorCode,
}

const NOT_SAVED: LockError = LockError {
    code: LockErrorCode::NotSaved,
};

/// Only time that is known to be short enough leaves the app unlocked; a clock that was set back says nothing.
fn locks_on_return(settings: LockSettings, backgrounded_at: Option<f64>, now: f64) -> bool {
    let Some(left) = backgrounded_at.filter(|_| settings.enabled) else {
        return false;
    };
    let away = now - left;
    away < 0.0 || away >= f64::from(settings.grace_seconds) * 1000.0
}

struct Inner {
    settings: LockSettings,
    locked: bool,
    authenticating: bool,
    active: bool,
    /// When the app last went to the background, until it is active again. Unix milliseconds.
    backgrounded_at: Option<f64>,
    /// The prompt comes by itself once for a launch or a return. After a cancel the user asks for it.
    prompt_due: bool,
    /// What the system's prompt says, in the user's language. None until a page was there to say it.
    reason: Option<String>,
    /// Screens that keep themselves out of recordings and the app switcher whatever the setting says, such as a code
    /// to link.
    hiders: BTreeSet<u32>,
    next_hider: u32,
    revision: u32,
}

impl Inner {
    fn state(&self) -> AppLockState {
        let shield = if self.locked {
            Shield::Locked
        } else if self.settings.enabled && !self.active {
            Shield::Cover
        } else {
            Shield::Hidden
        };
        AppLockState {
            enabled: self.settings.enabled,
            grace_seconds: self.settings.grace_seconds,
            locked: self.locked,
            authenticating: self.authenticating,
            active: self.active,
            hide_content: self.settings.hide_content,
            shield,
            revision: self.revision,
        }
    }

    fn privacy(&self) -> ScreenPrivacy {
        ScreenPrivacy {
            hide_content: self.settings.hide_content || !self.hiders.is_empty(),
            lock: self.settings.enabled,
            locked: self.locked,
        }
    }

    /// The lock's own prompt, when it is due and can be shown.
    fn takes_prompt(&mut self) -> bool {
        let takes = self.prompt_due && !self.authenticating && self.reason.is_some();
        if takes {
            self.prompt_due = false;
        }
        takes
    }
}

/// The app's one lock. A launch starts locked when the lock is on: that the app was unlocked is not remembered.
pub struct AppLock {
    inner: Mutex<Inner>,
    store: SettingsStore,
    auth: Arc<dyn OwnerAuth>,
    events: Arc<dyn EventSink>,
    /// What the system was last told to keep from sight. Held while it is told, so the last change is told last.
    told: tokio::sync::Mutex<Option<ScreenPrivacy>>,
}

impl AppLock {
    pub fn new(
        folder: Option<&Path>,
        auth: Arc<dyn OwnerAuth>,
        events: Arc<dyn EventSink>,
    ) -> Arc<Self> {
        let store = SettingsStore::in_folder(folder);
        let settings = store.lock();
        let inner = Inner {
            settings,
            locked: settings.enabled,
            authenticating: false,
            active: true,
            backgrounded_at: None,
            prompt_due: true,
            reason: None,
            hiders: BTreeSet::new(),
            next_hider: 1,
            revision: 0,
        };
        Arc::new(Self {
            inner: Mutex::new(inner),
            store,
            auth,
            events,
            told: tokio::sync::Mutex::new(None),
        })
    }

    pub fn state(&self) -> AppLockState {
        self.inner().state()
    }

    fn inner(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Changes the lock, and tells the page when what it draws changed. Told while the lock is held, so that changes
    /// are told in their order.
    fn change<T>(&self, change: impl FnOnce(&mut Inner) -> T) -> T {
        let mut inner = self.inner();
        let before = inner.state();
        let answer = change(&mut inner);
        if inner.state() != before {
            inner.revision = inner.revision.wrapping_add(1);
            let state = inner.state();
            self.events
                .tell(CoreEvent::AppLockChanged(AppLockChanged { state }));
        }
        answer
    }

    /// Tells the system what to keep from sight, when that is not what it was last told.
    async fn tell_privacy(&self, again: bool) {
        let mut told = self.told.lock().await;
        let privacy = self.inner().privacy();
        if again || *told != Some(privacy) {
            *told = Some(privacy);
            // There is nothing to do about a failure: the lock itself is not the system's.
            self.auth.set_privacy(privacy).await;
        }
    }

    /// A phone that does not answer is not taken for one that cannot: the lock must not open for that.
    async fn can_authenticate(&self) -> bool {
        self.auth
            .capability()
            .await
            .is_none_or(|capability| capability.available)
    }

    /// One at a time. Whoever is proven to be the owner may see the app. `optional`: where nobody can be proven,
    /// nobody is asked, as that must not lock the owner out for good.
    async fn prove(&self, optional: bool) -> bool {
        let asks = self.change(|inner| {
            let asks = !inner.authenticating;
            inner.authenticating = true;
            asks.then(|| inner.reason.clone().unwrap_or_default())
        });
        let Some(reason) = asks else {
            return false;
        };
        let skipped = optional && !self.can_authenticate().await;
        let proven = skipped || self.auth.authenticate(reason).await;
        self.change(|inner| {
            inner.authenticating = false;
            if proven {
                inner.backgrounded_at = None;
                inner.locked = false;
            }
        });
        self.tell_privacy(false).await;
        proven
    }

    /// A page is there to draw the lock: `reason` is what the system's prompt says, in the user's language. The
    /// system is told what to keep from sight, and the owner is asked for when the app starts locked.
    pub async fn open(self: &Arc<Self>, reason: String) -> AppLockState {
        self.opened(reason).await.0
    }

    /// `open`, with the prompt it started, for whoever waits for that to be over.
    async fn opened(self: &Arc<Self>, reason: String) -> (AppLockState, Option<JoinHandle<()>>) {
        let prompts = self.change(|inner| {
            inner.reason = Some(reason);
            inner.takes_prompt()
        });
        self.tell_privacy(true).await;
        (self.state(), prompts.then(|| self.prompt()))
    }

    /// The lock's own prompt, which nobody waits for.
    fn prompt(self: &Arc<Self>) -> JoinHandle<()> {
        let lock = Arc::clone(self);
        executor::spawn(async move {
            lock.request_unlock().await;
        })
    }

    /// Asks for the owner, when the app is locked.
    pub async fn request_unlock(&self) -> AppLockState {
        if self.state().locked {
            self.prove(true).await;
        }
        self.state()
    }

    /// Turning it on first proves that it can be turned off again; turning it off needs the owner, where one can be
    /// proven. Whoever is not proven changes nothing.
    pub async fn set_enabled(&self, enabled: bool) -> Result<AppLockState, LockError> {
        if enabled != self.state().enabled && self.prove(!enabled).await {
            self.save(|settings| settings.enabled = enabled)?;
            self.tell_privacy(false).await;
        }
        Ok(self.state())
    }

    /// A shorter time is anybody's to choose; a longer one the owner's.
    pub async fn set_grace(&self, seconds: u32) -> Result<AppLockState, LockError> {
        if !GRACE_PERIODS.contains(&seconds) {
            return Err(LockError {
                code: LockErrorCode::UnknownGrace,
            });
        }
        let state = self.state();
        if seconds == state.grace_seconds || state.authenticating {
            return Ok(state);
        }
        if seconds < state.grace_seconds || self.prove(true).await {
            self.save(|settings| settings.grace_seconds = seconds)?;
        }
        Ok(self.state())
    }

    pub async fn set_hide_content(&self, hide_content: bool) -> Result<AppLockState, LockError> {
        self.save(|settings| settings.hide_content = hide_content)?;
        self.tell_privacy(false).await;
        Ok(self.state())
    }

    /// Writes a choice, and then has it. A choice that cannot be written is not taken: the next launch would not
    /// have it.
    fn save(&self, change: impl FnOnce(&mut LockSettings)) -> Result<(), LockError> {
        let saved = self.store.change_lock(change).map_err(|_| NOT_SAVED)?;
        self.change(|inner| inner.take(saved));
        Ok(())
    }

    /// Keeps the screen out of recordings, screenshots where the system allows, and the app switcher until
    /// `show_again` is called with the answer (docs/device-linking-protocol.md, 6.6 item 4). The setting itself does
    /// not change.
    pub async fn hide_while_shown(&self) -> u32 {
        let hider = {
            let mut inner = self.inner();
            let hider = inner.next_hider;
            inner.next_hider = hider.wrapping_add(1);
            inner.hiders.insert(hider);
            hider
        };
        self.tell_privacy(false).await;
        hider
    }

    pub async fn show_again(&self, hider: u32) {
        self.inner().hiders.remove(&hider);
        self.tell_privacy(false).await;
    }

    /// With the app's data the choices went (`SettingsStore::clear`): the lock is off, without asking.
    pub async fn reset(&self) {
        let settings = self.store.lock();
        self.change(|inner| inner.take(settings));
        self.tell_privacy(false).await;
    }

    /// The web view's storage of 0.1.16 had the lock's choices, and the store took them over. A lock that was on
    /// there is on and locked, as at a launch: the page has shown nothing yet. Answers the prompt it started.
    pub async fn imported(self: &Arc<Self>) -> Option<JoinHandle<()>> {
        let settings = self.store.lock();
        let prompts = self.change(|inner| {
            let turned_on = settings.enabled && !inner.settings.enabled;
            inner.take(settings);
            if turned_on {
                inner.locked = true;
                inner.prompt_due = true;
            }
            turned_on && inner.takes_prompt()
        });
        self.tell_privacy(false).await;
        prompts.then(|| self.prompt())
    }

    /// The app came or went. Decided at once, in the order the system tells it; the system is told what to keep
    /// from sight, and the owner asked for, after that: the answer is that work, which nobody needs to wait for.
    pub fn scene_changed(self: &Arc<Self>, change: SceneChange) -> JoinHandle<()> {
        let prompts = self.change(|inner| match change.phase {
            ScenePhase::Inactive => {
                inner.active = false;
                false
            }
            ScenePhase::Background => {
                // The earliest counts, also when the app switcher is looked at in between.
                if inner.settings.enabled {
                    inner.backgrounded_at.get_or_insert(change.at_ms);
                }
                // The system's own prompt can send the app to the background.
                if !inner.authenticating {
                    inner.prompt_due = true;
                }
                inner.active = false;
                false
            }
            ScenePhase::Active => {
                let locks = locks_on_return(inner.settings, inner.backgrounded_at, change.at_ms);
                inner.backgrounded_at = None;
                // Locked and active at once: what is behind the cover is not shown in between.
                inner.active = true;
                inner.locked |= locks;
                inner.takes_prompt()
            }
        });
        let lock = Arc::clone(self);
        executor::spawn(async move {
            lock.tell_privacy(false).await;
            if prompts {
                lock.request_unlock().await;
            }
        })
    }
}

impl Inner {
    /// The choices as they are written now. A lock that is off locks nothing, and counts no time away.
    fn take(&mut self, settings: LockSettings) {
        self.settings = settings;
        if !settings.enabled {
            self.backgrounded_at = None;
            self.locked = false;
        }
    }
}

#[cfg(test)]
#[path = "lock_tests.rs"]
mod tests;
