// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no keyless linking. Built from docs/device-linking-protocol.md sections 6.2 (flow
// A), 6.3 (flow B), 6.4 and 6.6 (the approval and the device's authentication); the authentication is the phone's, as
// the port `OwnerAuth` asks it (translated from whitenoise-ios/whitenoise-ios/Core/AppLock.swift).
//! Linking by code. Flow A: the new device shows a code, the old device scans it. Flow B: the old device shows a code, the
//! new device scans it and shows three emoji, and the user taps the same row on the old device. `codeLinkChanged`
//! tells every change; `codeLinkState` reads it. See docs/device-linking-protocol.md.

use crate::Core;
pub use crate::{ipc::U64Text, linking::device::CodeLinkState, subscriptions::OpenError};

crate::api! { $ linking as linking_api;
    /// Where a link by code stands on this device.
    fn code_link_state(core) -> CodeLinkState;

    /// On the new device: shows a code for the other device to scan, a new one every two minutes. `deviceName` is the
    /// name this device suggests for itself (at most 64 bytes), `platform` its system's name; both are only shown. Answers
    /// once the first code can be shown, or why not. Ends any link by code that runs here.
    async fn show_link_code(core, device_name: String, platform: String) -> Result<CodeLinkState, OpenError>;

    /// On the old device: the text the live camera read on Settings → Devices → Link a new device, for the account of
    /// `scopeId`. Answers once the user can be asked to approve, or why not. Neither the text nor the key is logged.
    async fn scan_link_code(core, scope_id: U64Text, text: String) -> Result<CodeLinkState, OpenError>;

    /// On the old device: the user chose Link. Where the system can authenticate its owner, it asks first, with `reason` as
    /// its prompt (6.6). False when the owner was not proven or there is nothing to approve; the link waits then.
    async fn approve_code_link(core, reason: String) -> Result<bool, OpenError>;

    /// On the new device: the answer to "Sign in as …?". Nothing is stored before a yes.
    fn answer_link_sign_in(core, accept: bool) -> bool;

    /// Ends the link by code that runs here, on either device; the other device is told. False when none runs.
    fn cancel_code_link(core) -> bool;

    /// On the old device, flow B: shows a code on Settings → Devices → Link a new device, for the account of `scopeId`, for
    /// the new device to scan; a new one every two minutes until one is scanned, then it leaves the screen. Answers once
    /// the first code can be shown, or why not. Ends any link by code that runs here.
    async fn show_source_link_code(core, scope_id: U64Text) -> Result<CodeLinkState, OpenError>;

    /// On the new device, flow B: the text the camera read on the old device's screen. `deviceName` and `platform` as for
    /// `showLinkCode`. Answers once the three emoji can be shown (`checkEmoji`), or why not. The text is not logged.
    async fn scan_source_link_code(core, text: String, device_name: String, platform: String) -> CodeLinkState;

    /// On the old device, flow B: the row the user tapped (from 0, top first), or null for "None of these" (6.4). The right
    /// row goes on to the system's authentication with `reason` as its prompt and then sends the key: true. Any other
    /// answer ends the link and tells the new device: false, and the state says `notMatched`. False too when the owner was
    /// not proven; the rows stay then.
    async fn pick_link_row(core, row: Option<u32>, reason: String) -> Result<bool, OpenError>;

    /// On a new device that signed in with the profile key and is not linked (a join, spike #474): shows a code for the old
    /// device to scan, for the account of `scopeId`, as `showLinkCode` does. No key comes: once the old device's user
    /// approved, this device asks to be linked and the devices compare MDK's emoji themselves. Ends any link by code here.
    async fn show_join_code(core, scope_id: U64Text, device_name: String, platform: String)
        -> Result<CodeLinkState, OpenError>;

    /// On a new device that signed in with the profile key and is not linked, flow B: the text the camera read on the old
    /// device's screen, for the account of `scopeId`. As `scanSourceLinkCode`, except that no key comes. The text is not
    /// logged.
    async fn scan_join_code(core, scope_id: U64Text, text: String, device_name: String, platform: String)
        -> Result<CodeLinkState, OpenError>;
}

pub fn code_link_state(core: &Core) -> CodeLinkState {
    core.code_links().state()
}

pub async fn show_link_code(
    core: &Core,
    device_name: String,
    platform: String,
) -> Result<CodeLinkState, OpenError> {
    let links = core.code_links();
    Ok(links.show_code(core.clone(), device_name, platform).await)
}

pub async fn scan_link_code(
    core: &Core,
    scope_id: U64Text,
    text: String,
) -> Result<CodeLinkState, OpenError> {
    let links = core.code_links();
    links.scan_code(core.clone(), scope_id, text).await
}

pub async fn approve_code_link(core: &Core, reason: String) -> Result<bool, OpenError> {
    let links = core.code_links();
    if !matches!(links.state(), CodeLinkState::Approve { .. }) {
        return Ok(false);
    }
    if !owner_proven(core, reason).await {
        return Ok(false);
    }
    Ok(links.approve())
}

/// True where the phone authenticated its owner with `reason` as its prompt, or cannot ask. A computer is not asked
/// before a link: it never was, also since it can prove its owner for the app lock (desktop/owner.rs in the app).
async fn owner_proven(core: &Core, reason: String) -> bool {
    if core.platform().phone_system().is_none() {
        return true;
    }
    let owner = core.owner_auth();
    let can = owner
        .capability()
        .await
        .is_some_and(|capability| capability.available);
    !can || owner.authenticate(reason).await
}

pub fn answer_link_sign_in(core: &Core, accept: bool) -> bool {
    core.code_links().answer_sign_in(accept)
}

pub fn cancel_code_link(core: &Core) -> bool {
    core.code_links().cancel()
}

pub async fn show_source_link_code(
    core: &Core,
    scope_id: U64Text,
) -> Result<CodeLinkState, OpenError> {
    let links = core.code_links();
    links.show_source_code(core.clone(), scope_id).await
}

pub async fn scan_source_link_code(
    core: &Core,
    text: String,
    device_name: String,
    platform: String,
) -> CodeLinkState {
    let links = core.code_links();
    links
        .scan_source_code(core.clone(), text, device_name, platform)
        .await
}

pub async fn pick_link_row(
    core: &Core,
    row: Option<u32>,
    reason: String,
) -> Result<bool, OpenError> {
    let links = core.code_links();
    if links.pick_row(row) != Some(true) {
        return Ok(false);
    }
    if !owner_proven(core, reason).await {
        return Ok(false);
    }
    Ok(links.approve())
}

pub async fn show_join_code(
    core: &Core,
    scope_id: U64Text,
    device_name: String,
    platform: String,
) -> Result<CodeLinkState, OpenError> {
    let links = core.code_links();
    links
        .show_join_code(core.clone(), scope_id, device_name, platform)
        .await
}

pub async fn scan_join_code(
    core: &Core,
    scope_id: U64Text,
    text: String,
    device_name: String,
    platform: String,
) -> Result<CodeLinkState, OpenError> {
    let links = core.code_links();
    links
        .scan_join_code(core.clone(), scope_id, text, device_name, platform)
        .await
}

#[cfg(test)]
mod tests {
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };

    use async_trait::async_trait;

    use super::*;
    use crate::{
        api::app::AppInfo,
        ports::{
            CoreEvent, OwnerAuth, Platform,
            platform::{
                Appearance, Biometry, CameraAccess, LockCapability, PhoneSystem, ScreenPrivacy,
            },
        },
        runtime::{
            MarmotHost, RuntimeOwner,
            testing::{self, MemorySecretStore},
        },
    };

    /// A system: which it is, whether it can prove its owner, whether the owner is there, and how often it asked.
    struct System {
        phone: Option<PhoneSystem>,
        capability: Option<bool>,
        owner_is_there: bool,
        prompts: AtomicUsize,
    }

    #[async_trait]
    impl OwnerAuth for System {
        async fn capability(&self) -> Option<LockCapability> {
            self.capability.map(|available| LockCapability {
                available,
                biometry: Biometry::None,
            })
        }

        async fn authenticate(&self, _: String) -> bool {
            self.prompts.fetch_add(1, Ordering::SeqCst);
            self.owner_is_there
        }

        async fn set_privacy(&self, _: ScreenPrivacy) -> bool {
            false
        }

        async fn release_cover(&self, _: u32) {}
    }

    #[async_trait]
    impl Platform for System {
        fn phone_system(&self) -> Option<PhoneSystem> {
            self.phone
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

        fn protect_file(&self, _: &std::path::Path) -> bool {
            true
        }
    }

    /// Whether the owner counts as proven on such a system, and how often the system asked.
    async fn proven(
        phone: Option<PhoneSystem>,
        capability: Option<bool>,
        owner_is_there: bool,
    ) -> (bool, usize) {
        let system = Arc::new(System {
            phone,
            capability,
            owner_is_there,
            prompts: AtomicUsize::new(0),
        });
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        let about = AppInfo {
            version: "1.0.0".to_owned(),
            mdk_version: "1.0.0".to_owned(),
            mdk_commit: "0000000".to_owned(),
        };
        let core = Core::builder(
            RuntimeOwner::new(MarmotHost::new(None, config)),
            about,
            Arc::new(|_: CoreEvent| {}),
        )
        .owner_auth(system.clone())
        .platform(system.clone())
        .build();
        let proven = owner_proven(&core, "Link a new device".to_owned()).await;
        (proven, system.prompts.load(Ordering::SeqCst))
    }

    #[tokio::test]
    async fn a_phone_that_can_prove_its_owner_asks_before_a_link_and_a_computer_is_not_asked() {
        let iphone = Some(PhoneSystem::Ios);
        assert_eq!(proven(iphone, Some(true), true).await, (true, 1));
        assert_eq!(proven(iphone, Some(true), false).await, (false, 1));
        // No passcode, or a phone that did not say: there is nothing to ask with, and the link goes on.
        assert_eq!(proven(iphone, Some(false), false).await, (true, 0));
        assert_eq!(proven(iphone, None, false).await, (true, 0));
        // A computer, also one with Touch ID.
        assert_eq!(proven(None, Some(true), false).await, (true, 0));
    }

    #[tokio::test]
    async fn nothing_is_approved_and_no_owner_asked_while_no_link_waits_for_it() {
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        let about = AppInfo {
            version: "1.0.0".to_owned(),
            mdk_version: "1.0.0".to_owned(),
            mdk_commit: "0000000".to_owned(),
        };
        let system = Arc::new(System {
            phone: Some(PhoneSystem::Android),
            capability: Some(true),
            owner_is_there: true,
            prompts: AtomicUsize::new(0),
        });
        let core = Core::builder(
            RuntimeOwner::new(MarmotHost::new(None, config)),
            about,
            Arc::new(|_: CoreEvent| {}),
        )
        .owner_auth(system.clone())
        .platform(system.clone())
        .build();
        assert!(matches!(code_link_state(&core), CodeLinkState::Idle));
        assert_eq!(
            approve_code_link(&core, "Link".to_owned()).await.ok(),
            Some(false)
        );
        assert_eq!(
            pick_link_row(&core, Some(0), "Link".to_owned()).await.ok(),
            Some(false)
        );
        assert!(!answer_link_sign_in(&core, true));
        assert!(!cancel_code_link(&core));
        assert_eq!(system.prompts.load(Ordering::SeqCst), 0);
    }
}

#[cfg(test)]
#[path = "linking_tests.rs"]
mod command_tests;
