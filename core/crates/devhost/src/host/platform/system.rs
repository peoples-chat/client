// SPDX-License-Identifier: AGPL-3.0-only
//! The system of a world's page, as the core asks it: which it is, whether it can prove its owner, the camera, the
//! system's settings. It answers as the fake back end's phone and computers do at first
//! (src/backend/fake/areas/phone.ts): the owner is there and confirms, nobody was asked about the camera yet.

use std::{
    path::Path,
    sync::{Mutex, PoisonError},
};

use async_trait::async_trait;
use pc_domain::ports::{
    desktop::DesktopSystem,
    platform::{
        Appearance, Biometry, CameraAccess, LockCapability, OwnerAuth, PhoneSystem, Platform,
        ScreenPrivacy,
    },
};

use super::Device;

pub(super) struct System {
    phone: Option<PhoneSystem>,
    capability: LockCapability,
    /// The link the system opened the app with, until the page takes it.
    link: Mutex<Option<String>>,
}

impl System {
    pub(super) fn of(device: Device, link: Option<String>) -> Self {
        // A phone with a passcode; an iPhone with Face ID, and Android does not say what it has. A computer's own
        // prompt: Touch ID or the password on a Mac, Windows Hello, none on Linux (src-tauri/src/desktop/owner.rs).
        let (available, biometry) = match device {
            Device::Phone(PhoneSystem::Ios) => (true, Biometry::FaceId),
            Device::Phone(PhoneSystem::Android) => (true, Biometry::None),
            Device::Computer(DesktopSystem::Macos) => (true, Biometry::TouchId),
            Device::Computer(DesktopSystem::Windows) => (true, Biometry::None),
            Device::Computer(DesktopSystem::Linux) => (false, Biometry::None),
        };
        let phone = match device {
            Device::Phone(system) => Some(system),
            Device::Computer(_) => None,
        };
        Self {
            phone,
            capability: LockCapability {
                available,
                biometry,
            },
            link: Mutex::new(link),
        }
    }
}

#[async_trait]
impl OwnerAuth for System {
    async fn capability(&self) -> Option<LockCapability> {
        Some(self.capability)
    }

    /// The owner is there and confirms, where the system can ask at all.
    async fn authenticate(&self, _: String) -> bool {
        self.capability.available
    }

    /// Only a phone keeps the app from sight.
    async fn set_privacy(&self, _: ScreenPrivacy) -> bool {
        self.phone.is_some()
    }

    async fn release_cover(&self, _: u32) {}
}

#[async_trait]
impl Platform for System {
    fn phone_system(&self) -> Option<PhoneSystem> {
        self.phone
    }

    /// A computer's window takes the theme as a phone's bars do.
    async fn set_appearance(&self, _: Appearance) -> bool {
        true
    }

    async fn camera_access(&self) -> CameraAccess {
        CameraAccess::NotDetermined
    }

    /// Only a phone has settings of the app to open.
    async fn open_app_settings(&self) -> bool {
        self.phone.is_some()
    }

    fn take_opened_link(&self) -> Option<String> {
        self.link
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take()
    }

    fn protect_file(&self, _: &Path) -> bool {
        true
    }
}
