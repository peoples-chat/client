// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/AppLock.swift (AppLockCapability), Core/WindowCaptureProtection.swift
// and Profile/QRScannerFailure.swift (camera authorisation), as the core asks for them
//! The system the app runs on, as far as the app asks it: whether it can prove its owner and the prompt for it, what
//! it keeps from sight (`OwnerAuth`); which system it is, the app's theme on what the system draws, the camera's
//! permission, the system's settings of the app, the link the system opened the app with, and a file kept unreadable
//! while the device is locked (`Platform`). And what the system tells of the app coming and going (`SceneChange`),
//! which whoever runs the core hands on (`Core::scene_changed`).
//!
//! The types here are what the page sends and gets. A phone's native side has types of the same shape
//! (plugins/phone), and the app converts between the two.

use std::path::Path;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use specta::Type;

/// A phone's system.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PhoneSystem {
    Ios,
    Android,
}

/// What the phone recognises its owner by.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Biometry {
    /// A passcode only, or Android, which does not say.
    None,
    FaceId,
    TouchId,
    OpticId,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LockCapability {
    /// Whether the owner can be authenticated: by biometrics or the phone's own passcode.
    pub available: bool,
    pub biometry: Biometry,
}

/// Whether the app may use the camera.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum CameraAccess {
    Granted,
    NotDetermined,
    Denied,
    /// By the phone's administrator or parental controls: the user cannot change it.
    Restricted,
}

/// What is to be kept from sight.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ScreenPrivacy {
    /// In the app switcher and in recordings.
    pub hide_content: bool,
    /// The app lock is on: the app is covered while it is not in use, and until `release_cover`.
    pub lock: bool,
    /// The lock screen is shown.
    pub locked: bool,
}

/// The app's theme, as the system's own parts are to show it: the status bar, the keyboard, the cover.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ThemeChoice {
    /// The system's.
    #[default]
    System,
    Light,
    Dark,
}

/// The theme, and whether it comes out dark: Android's bars are set by the outcome, not by the choice.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Appearance {
    pub theme: ThemeChoice,
    pub dark: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ScenePhase {
    Active,
    /// On the screen but not in use: a system alert, the app switcher.
    Inactive,
    Background,
}

/// The app came or went.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SceneChange {
    pub phase: ScenePhase,
    /// When it happened, in Unix milliseconds. It can be heard of much later, when the app runs again.
    #[specta(type = u32)]
    pub at_ms: f64,
    /// Names the cover of this change, for `release_cover`.
    pub cover: u32,
}

/// The system proves who holds the device, and keeps the app from sight.
#[async_trait]
pub trait OwnerAuth: Send + Sync {
    /// Whether the device can authenticate its owner; none when the system did not say.
    async fn capability(&self) -> Option<LockCapability>;

    /// Asks the owner to prove who they are, with the system's own prompt. False when they did not.
    async fn authenticate(&self, reason: String) -> bool;

    /// What is to be kept from sight from now on. False when the system was not told.
    async fn set_privacy(&self, privacy: ScreenPrivacy) -> bool;

    /// The page shows what it may show since the change that `cover` names, so the system's cover can go.
    async fn release_cover(&self, cover: u32);
}

/// The system the app runs on.
#[async_trait]
pub trait Platform: Send + Sync {
    /// The phone's system; none on a computer.
    fn phone_system(&self) -> Option<PhoneSystem>;

    /// The app's theme for what the system draws. False when the system was not told.
    async fn set_appearance(&self, appearance: Appearance) -> bool;

    /// Whether the app may use the camera, as far as the system says before it is used.
    async fn camera_access(&self) -> CameraAccess;

    /// Opens the system's settings of the app. False when that failed.
    async fn open_app_settings(&self) -> bool;

    /// The link the system opened the app with, once.
    fn take_opened_link(&self) -> Option<String>;

    /// Makes a file unreadable while the device is locked, and says whether it is so now. True where files are never
    /// readable then, and where the system has no such lock.
    fn protect_file(&self, path: &Path) -> bool;
}

/// A system that says nothing and does nothing: a test's.
pub struct NoPlatform;

#[async_trait]
impl OwnerAuth for NoPlatform {
    async fn capability(&self) -> Option<LockCapability> {
        None
    }

    async fn authenticate(&self, _: String) -> bool {
        false
    }

    async fn set_privacy(&self, _: ScreenPrivacy) -> bool {
        false
    }

    async fn release_cover(&self, _: u32) {}
}

#[async_trait]
impl Platform for NoPlatform {
    fn phone_system(&self) -> Option<PhoneSystem> {
        None
    }

    async fn set_appearance(&self, _: Appearance) -> bool {
        false
    }

    async fn camera_access(&self) -> CameraAccess {
        CameraAccess::NotDetermined
    }

    async fn open_app_settings(&self) -> bool {
        false
    }

    fn take_opened_link(&self) -> Option<String> {
        None
    }

    fn protect_file(&self, _: &Path) -> bool {
        true
    }
}
