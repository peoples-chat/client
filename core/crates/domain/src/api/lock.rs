// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppLock.swift (what the settings and the lock
// screen ask of it)
//! The app lock, as a page draws it and asks of it. The lock itself is `session::lock`: it hears of the app coming and
//! going from the system, and tells `appLockChanged` when what a page draws changed.

use crate::Core;
pub use crate::session::lock::{AppLockChanged, AppLockState, LockError, Shield};

crate::api! { $ lock as lock_api;
    /// A page is there to draw the lock. `reason` is what the system's prompt says, in the user's language. The
    /// system is told what to keep from sight, and the owner is asked for when the app starts locked.
    async fn open_app_lock(core, reason: String) -> AppLockState;

    /// Asks for the owner with the system's prompt, when the app is locked. Answers when the prompt is over.
    async fn request_unlock(core) -> AppLockState;

    /// Turns the lock on or off, once the owner is proven. Whoever is not proven changes nothing, which the answer
    /// shows.
    async fn set_app_lock_enabled(core, enabled: bool) -> Result<AppLockState, LockError>;

    /// How long the app may stay unlocked after it was left, in seconds. A longer time needs the owner.
    async fn set_app_lock_grace(core, seconds: u32) -> Result<AppLockState, LockError>;

    /// Whether the screens are kept out of the app switcher and of recordings.
    async fn set_hide_content(core, hide_content: bool) -> Result<AppLockState, LockError>;

    /// A screen that keeps itself from sight whatever the setting says is shown, such as a code to link. Answers the
    /// name to call `show_screen_again` with.
    async fn hide_screen_while_shown(core) -> u32;

    /// That screen is gone.
    async fn show_screen_again(core, hider: u32);
}

pub async fn open_app_lock(core: &Core, reason: String) -> AppLockState {
    core.app_lock().open(reason).await
}

pub async fn request_unlock(core: &Core) -> AppLockState {
    core.app_lock().request_unlock().await
}

pub async fn set_app_lock_enabled(core: &Core, enabled: bool) -> Result<AppLockState, LockError> {
    core.app_lock().set_enabled(enabled).await
}

pub async fn set_app_lock_grace(core: &Core, seconds: u32) -> Result<AppLockState, LockError> {
    core.app_lock().set_grace(seconds).await
}

pub async fn set_hide_content(core: &Core, hide_content: bool) -> Result<AppLockState, LockError> {
    core.app_lock().set_hide_content(hide_content).await
}

pub async fn hide_screen_while_shown(core: &Core) -> u32 {
    core.app_lock().hide_while_shown().await
}

pub async fn show_screen_again(core: &Core, hider: u32) {
    core.app_lock().show_again(hider).await;
}
