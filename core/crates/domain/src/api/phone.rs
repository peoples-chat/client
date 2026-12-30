// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppLock.swift (what the system answers) and
// whitenoise-android's ui/ChatLinkRoute.kt (accountsHoldingChat, and the account a chat opens in)
//! The system the app runs on: authentication, screen privacy, the camera's permission, opened links. The commands ask
//! the ports `OwnerAuth` and `Platform`; in the app those are src-tauri/src/plugins/phone.rs. See
//! plugins/phone/README.md.

use crate::{Core, error::CommandError, ids::group_id_from_hex};
pub use crate::{
    ports::platform::{
        Appearance, Biometry, CameraAccess, LockCapability, PhoneSystem, ScreenPrivacy, ThemeChoice,
    },
    session::links::{ChatDestination, ResolvedLink},
    subscriptions::OpenError,
};

crate::api! { $ phone as phone_api;
    /// The phone's system; none on a computer, which has no scanner and locks with its own prompt.
    fn phone_system(core) -> Option<PhoneSystem>;

    /// Whether the device can authenticate its owner; none when the phone did not say. A computer asks its own system:
    /// Touch ID or the password on a Mac, Windows Hello on Windows; Linux cannot (src/desktop/owner.rs).
    async fn lock_capability(core) -> Option<LockCapability>;

    /// The page shows what it may show since the change that `cover` names, so the app's cover can go.
    async fn release_cover(core, cover: u32);

    /// The app's theme reaches what the system draws: the window's title bar on a computer; the status bar, the keyboard
    /// and the privacy cover on a phone. False when the system was not told.
    async fn set_appearance(core, appearance: Appearance) -> bool;

    /// Whether the app may use the camera, as far as the system says before it is used.
    async fn camera_access(core) -> CameraAccess;

    /// Opens the system's settings of the app. False when that failed.
    async fn open_app_settings(core) -> bool;

    /// The link the system opened the app with, once. `linkOpened` says there is one.
    fn take_opened_link(core) -> Option<String>;

    /// What a link names: one the system opened the app with, a scanned code or a pasted text. It is untrusted, and
    /// nothing but the core reads one.
    fn resolve_link(core, text: String) -> ResolvedLink;

    /// The account a link to a chat opens it in: the active one when it has the chat, else the only one that has it;
    /// several are for the user to choose among.
    async fn chat_link_destination(core, group_id_hex: String, active_account_ref: Option<String>)
        -> Result<ChatDestination, OpenError>;
}

pub fn phone_system(core: &Core) -> Option<PhoneSystem> {
    core.platform().phone_system()
}

pub async fn lock_capability(core: &Core) -> Option<LockCapability> {
    core.owner_auth().capability().await
}

pub async fn release_cover(core: &Core, cover: u32) {
    core.owner_auth().release_cover(cover).await;
}

pub async fn set_appearance(core: &Core, appearance: Appearance) -> bool {
    core.platform().set_appearance(appearance).await
}

pub async fn camera_access(core: &Core) -> CameraAccess {
    core.platform().camera_access().await
}

pub async fn open_app_settings(core: &Core) -> bool {
    core.platform().open_app_settings().await
}

pub fn take_opened_link(core: &Core) -> Option<String> {
    core.platform().take_opened_link()
}

pub fn resolve_link(_core: &Core, text: String) -> ResolvedLink {
    crate::session::links::resolve(&text)
}

pub async fn chat_link_destination(
    core: &Core,
    group_id_hex: String,
    active_account_ref: Option<String>,
) -> Result<ChatDestination, OpenError> {
    let holders = accounts_holding_chat(core, group_id_hex).await?;
    Ok(crate::session::links::destination(
        holders,
        active_account_ref.as_deref(),
    ))
}

/// The signed-in accounts that have a chat, by the names commands take.
pub async fn accounts_holding_chat(
    core: &Core,
    group_id_hex: String,
) -> Result<Vec<String>, OpenError> {
    let group_id_hex = hex::encode(group_id_from_hex(&group_id_hex)?.as_slice());
    let lease = core.runtime().lease_for_user().await?;
    let accounts = lease.runtime.accounts().clone();
    let managed = tokio::task::spawn_blocking(move || accounts.managed_accounts())
        .await
        .map_err(|_| CommandError::Runtime {
            details: "reading the accounts stopped".to_owned(),
        })??;
    let mut holders = Vec::new();
    for account in managed {
        if account.signed_out || account.unlinked {
            continue;
        }
        let row = lease
            .runtime
            .presented_chat_list_row(&account.label, &group_id_hex)
            .await?;
        if row.is_some() {
            holders.push(account.label);
        }
    }
    Ok(holders)
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use async_trait::async_trait;

    use super::*;
    use crate::{
        api::app::AppInfo,
        ports::{CoreEvent, OwnerAuth, Platform},
        runtime::{
            MarmotHost, RuntimeOwner,
            testing::{self, MemorySecretStore},
        },
    };

    /// An iPhone with Face ID whose owner is there, and what it was asked.
    #[derive(Default)]
    struct Iphone {
        asked: Mutex<Vec<String>>,
        link: Mutex<Option<String>>,
    }

    impl Iphone {
        fn heard(&self, what: String) {
            self.asked.lock().expect("asked").push(what);
        }
    }

    #[async_trait]
    impl OwnerAuth for Iphone {
        async fn capability(&self) -> Option<LockCapability> {
            Some(LockCapability {
                available: true,
                biometry: Biometry::FaceId,
            })
        }

        async fn authenticate(&self, reason: String) -> bool {
            self.heard(format!("authenticate: {reason}"));
            true
        }

        async fn set_privacy(&self, privacy: ScreenPrivacy) -> bool {
            self.heard(format!("privacy: {privacy:?}"));
            true
        }

        async fn release_cover(&self, cover: u32) {
            self.heard(format!("release cover {cover}"));
        }
    }

    #[async_trait]
    impl Platform for Iphone {
        fn phone_system(&self) -> Option<PhoneSystem> {
            Some(PhoneSystem::Ios)
        }

        async fn set_appearance(&self, appearance: Appearance) -> bool {
            self.heard(format!("appearance: {appearance:?}"));
            true
        }

        async fn camera_access(&self) -> CameraAccess {
            CameraAccess::Denied
        }

        async fn open_app_settings(&self) -> bool {
            self.heard("settings".to_owned());
            true
        }

        fn take_opened_link(&self) -> Option<String> {
            self.link.lock().expect("link").take()
        }

        fn protect_file(&self, _: &std::path::Path) -> bool {
            true
        }
    }

    /// A core that asks nothing of its runtime.
    fn builder() -> crate::CoreBuilder {
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        let about = AppInfo {
            version: "1.0.0".to_owned(),
            mdk_version: "1.0.0".to_owned(),
            mdk_commit: "0000000".to_owned(),
        };
        Core::builder(
            RuntimeOwner::new(MarmotHost::new(None, config)),
            about,
            Arc::new(|_: CoreEvent| {}),
        )
    }

    #[tokio::test]
    async fn the_commands_ask_the_system_the_core_was_given() {
        let phone = Arc::new(Iphone::default());
        *phone.link.lock().expect("link") = Some("marmot://chat/aa".to_owned());
        let core = builder()
            .owner_auth(phone.clone())
            .platform(phone.clone())
            .build();

        assert_eq!(phone_system(&core), Some(PhoneSystem::Ios));
        assert_eq!(
            lock_capability(&core).await,
            Some(LockCapability {
                available: true,
                biometry: Biometry::FaceId,
            })
        );
        // The lock is the one that asks it to keep the app from sight, and for the owner (`api::lock`).
        let privacy = ScreenPrivacy {
            hide_content: true,
            lock: false,
            locked: false,
        };
        crate::api::lock::open_app_lock(&core, "Unlock peoples.chat".to_owned()).await;
        release_cover(&core, 7).await;
        let appearance = Appearance {
            theme: ThemeChoice::Dark,
            dark: true,
        };
        assert!(set_appearance(&core, appearance).await);
        assert_eq!(camera_access(&core).await, CameraAccess::Denied);
        assert!(open_app_settings(&core).await);
        // The link is taken once.
        assert_eq!(take_opened_link(&core).as_deref(), Some("marmot://chat/aa"));
        assert_eq!(take_opened_link(&core), None);

        assert_eq!(
            *phone.asked.lock().expect("asked"),
            [
                format!("privacy: {privacy:?}"),
                "release cover 7".to_owned(),
                format!("appearance: {appearance:?}"),
                "settings".to_owned(),
            ]
        );
    }

    /// A core that was given no system.
    #[tokio::test]
    async fn a_core_without_a_system_proves_no_owner_and_says_nothing() {
        let core = builder().build();
        assert_eq!(phone_system(&core), None);
        assert_eq!(lock_capability(&core).await, None);
        release_cover(&core, 1).await;
        assert!(!set_appearance(&core, Appearance::default()).await);
        assert_eq!(camera_access(&core).await, CameraAccess::NotDetermined);
        assert!(!open_app_settings(&core).await);
        assert_eq!(take_opened_link(&core), None);
    }
}

#[cfg(test)]
#[path = "phone_tests.rs"]
mod command_tests;
