// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/push.rs and notification.rs (settings),
// and whitenoise-ios/Shared/ChatMuteStore.swift, NotificationPreviewStore.swift, MutedChatMentionsStore.swift.
//! Notifications and push. See plugins/push/README.md and docs/notifications.md.

use marmot_app::MarmotAppRuntime;

use crate::{
    Core,
    error::CommandError,
    ids::group_id_from_hex,
    notify::{self},
    runtime::{OpenRuntime, RuntimeLease},
    scope::{ScopeAccount, SessionState},
};
pub use crate::{
    ipc::U64Text,
    notify::{
        ChatNotifyMode, NotificationPreferences, NotificationPreviewMode,
        push::{NotificationSettings, PushError, PushRegistration, PushStatus},
        state::{ChatNotifyState, NotifyError},
    },
};

crate::api! { $ notifications as notifications_api;
    /// What notifies from one chat of the scope's account, and until when a mute holds.
    async fn chat_notify_mode(core, scope_id: U64Text, group_id_hex: String) -> Result<ChatNotifyState, NotifyError>;

    /// Every message, mentions only, or nothing (muted until unmuted). Ends a mute for a while.
    async fn set_chat_notify_mode(core, scope_id: U64Text, group_id_hex: String, mode: ChatNotifyMode)
        -> Result<ChatNotifyState, NotifyError>;

    /// The device's preview mode and whether mentions get through a mute. For every account.
    async fn notification_preferences(core) -> Result<NotificationPreferences, NotifyError>;

    async fn set_notification_preview_mode(core, mode: NotificationPreviewMode)
        -> Result<NotificationPreferences, NotifyError>;

    async fn set_mentions_break_through_mute(core, enabled: bool) -> Result<NotificationPreferences, NotifyError>;

    /// "Notify me about calls" of the scope's account (board 1.8.8): whether the system rings its calls and tells of the
    /// missed ones. On until turned off. White Noise has no calls.
    async fn call_notifications(core, scope_id: U64Text) -> Result<bool, NotifyError>;

    /// Turns "Notify me about calls" on or off for the scope's account. Answers what is now stored. The app still rings.
    async fn set_call_notifications(core, scope_id: U64Text, enabled: bool) -> Result<bool, NotifyError>;

    /// An account's choices about notifications.
    async fn notification_settings(core, account_ref: String) -> Result<NotificationSettings, PushError>;

    /// Turning them on first asks the user to allow notifications.
    async fn set_local_notifications_enabled(core, account_ref: String, enabled: bool)
        -> Result<NotificationSettings, PushError>;

    /// A new account's question (docs/notifications.md, "Asking to notify"): asks the user to allow notifications, on phones,
    /// and turns the account's on when they do, off when they do not; with push, through the push plugin, and push too. The
    /// page asks once, after the account's first invite is shared or its first message sent. Best effort, so never an error.
    async fn ask_to_notify(core, account_ref: String) -> Result<(), PushError>;

    /// What the device has for push, whatever the account.
    async fn push_status(core) -> Result<PushStatus, PushError>;

    /// Turns push on or off for an account. Turning it on first asks the user to allow notifications.
    async fn set_native_push_enabled(core, account_ref: String, enabled: bool) -> Result<NotificationSettings, PushError>;

    /// An account's registration on this device, if it has one.
    async fn push_registration(core, account_ref: String) -> Result<Option<PushRegistration>, PushError>;

    /// Registers an account now, with the token the device has.
    async fn sync_push_registration(core, account_ref: String) -> Result<PushRegistration, PushError>;

    /// Asks the user to allow notifications, and the system for a token. `pushStatusChanged` says when it is there.
    async fn request_push_token(core) -> Result<(), PushError>;

    /// Forgets the token and waits for a new one, ten seconds at most.
    async fn refresh_push_token(core) -> Result<(), PushError>;
}

pub async fn notification_settings(
    core: &Core,
    account_ref: String,
) -> Result<NotificationSettings, PushError> {
    core.push().settings(&account_ref).await
}

pub async fn set_local_notifications_enabled(
    core: &Core,
    account_ref: String,
    enabled: bool,
) -> Result<NotificationSettings, PushError> {
    let settings = core.push().set_local(&account_ref, enabled).await?;
    if !enabled {
        notify::background::delivery::local_notifications_turned_off(core.background()).await;
    }
    Ok(settings)
}

pub async fn ask_to_notify(core: &Core, account_ref: String) -> Result<(), PushError> {
    core.push().enable_by_default(&account_ref).await;
    Ok(())
}

pub async fn push_status(core: &Core) -> Result<PushStatus, PushError> {
    core.push().status().await
}

pub async fn set_native_push_enabled(
    core: &Core,
    account_ref: String,
    enabled: bool,
) -> Result<NotificationSettings, PushError> {
    core.push().set_native(&account_ref, enabled).await
}

pub async fn push_registration(
    core: &Core,
    account_ref: String,
) -> Result<Option<PushRegistration>, PushError> {
    core.push().registration(&account_ref).await
}

pub async fn sync_push_registration(
    core: &Core,
    account_ref: String,
) -> Result<PushRegistration, PushError> {
    core.push().sync_now(&account_ref).await
}

pub async fn request_push_token(core: &Core) -> Result<(), PushError> {
    core.push().request_token().await
}

pub async fn refresh_push_token(core: &Core) -> Result<(), PushError> {
    core.push().refresh_token().await
}

pub async fn chat_notify_mode(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<ChatNotifyState, NotifyError> {
    let store = notify::state::store(core.runtime())?;
    let group_id_hex = normalized_group(&group_id_hex)?;
    let lease = core.runtime().lease()?;
    blocking(lease, core.session(), scope_id, move |native, account| {
        Ok(notify::state::read_state(
            &store,
            native,
            &account.account_ref,
            &account.account_id_hex,
            &group_id_hex,
        )
        .map_err(CommandError::from)?)
    })
    .await
}

pub async fn set_chat_notify_mode(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    mode: ChatNotifyMode,
) -> Result<ChatNotifyState, NotifyError> {
    let store = notify::state::store(core.runtime())?;
    let group_id_hex = normalized_group(&group_id_hex)?;
    let lease = core.runtime().lease_for_user().await?;
    blocking(lease, core.session(), scope_id, move |native, account| {
        notify::state::write_mode(
            &store,
            native,
            &account.account_ref,
            &account.account_id_hex,
            &group_id_hex,
            mode,
        )
    })
    .await
}

pub async fn notification_preferences(core: &Core) -> Result<NotificationPreferences, NotifyError> {
    let store = notify::state::store(core.runtime())?;
    off_thread(move || Ok(store.preferences())).await
}

pub async fn set_notification_preview_mode(
    core: &Core,
    mode: NotificationPreviewMode,
) -> Result<NotificationPreferences, NotifyError> {
    let store = notify::state::store(core.runtime())?;
    let saved = off_thread(move || {
        store
            .set_preview_mode(mode)
            .map_err(|_| NotifyError::UNWRITABLE)
    })
    .await?;
    // What waits was worded in the mode left behind (White Noise: `cancelForegroundBatches` after `setPreviewMode`).
    core.local_notifications().preview_changed();
    Ok(saved)
}

pub async fn set_mentions_break_through_mute(
    core: &Core,
    enabled: bool,
) -> Result<NotificationPreferences, NotifyError> {
    let store = notify::state::store(core.runtime())?;
    off_thread(move || {
        store
            .set_mentions_break_through_mute(enabled)
            .map_err(|_| NotifyError::UNWRITABLE)
    })
    .await
}

pub async fn call_notifications(core: &Core, scope_id: U64Text) -> Result<bool, NotifyError> {
    let store = notify::state::store(core.runtime())?;
    let account = core
        .session()
        .scope(scope_id.into())?
        .account()
        .account_id_hex
        .clone();
    off_thread(move || Ok(store.snapshot().call_notifications(&account))).await
}

pub async fn set_call_notifications(
    core: &Core,
    scope_id: U64Text,
    enabled: bool,
) -> Result<bool, NotifyError> {
    let store = notify::state::store(core.runtime())?;
    let account = core
        .session()
        .scope(scope_id.into())?
        .account()
        .account_id_hex
        .clone();
    off_thread(move || {
        store
            .set_call_notifications(&account, enabled)
            .map_err(|_| NotifyError::UNWRITABLE)
    })
    .await
}

fn normalized_group(group_id_hex: &str) -> Result<String, CommandError> {
    Ok(hex::encode(group_id_from_hex(group_id_hex)?.as_slice()))
}

pub async fn off_thread<T: Send + 'static>(
    call: impl FnOnce() -> Result<T, NotifyError> + Send + 'static,
) -> Result<T, NotifyError> {
    tokio::task::spawn_blocking(call)
        .await
        .map_err(|_| NotifyError::UNWRITABLE)?
}

/// MDK's storage and the file are read on a blocking thread, for the scope's account.
async fn blocking<T: Send + 'static>(
    lease: RuntimeLease<OpenRuntime>,
    session: &SessionState,
    scope_id: U64Text,
    call: impl FnOnce(&MarmotAppRuntime, &ScopeAccount) -> Result<T, NotifyError> + Send + 'static,
) -> Result<T, NotifyError> {
    let scope = session.scope(scope_id.into())?;
    let native = lease.runtime.clone();
    let account = scope.account().clone();
    let answer = tokio::task::spawn_blocking(move || call(&native, &account))
        .await
        .map_err(|_| CommandError::Runtime {
            details: "a notification call stopped".to_owned(),
        })?;
    drop(lease);
    answer
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use async_trait::async_trait;
    use marmot_account::AccountHome;
    use serde_json::json;

    use super::*;
    use crate::{
        CoreBuilder,
        api::app::AppInfo,
        notify::push::{NotificationPermission, PushPlatform, PushServerConfig, PushUnavailable},
        ports::{
            CoreEvent, Platform,
            platform::{Appearance, CameraAccess, PhoneSystem},
            push::{DeviceEvent, Permission, Unavailable, testing::Scripted},
        },
        runtime::{
            AppRuntime, MarmotHost, RuntimeOwner,
            testing::{self, MemorySecretStore},
        },
    };

    /// What the core told, by the events' names.
    type Told = Arc<Mutex<Vec<&'static str>>>;

    fn builder(runtime: AppRuntime, told: &Told) -> CoreBuilder {
        let about = AppInfo {
            version: "1.0.0".to_owned(),
            mdk_version: "1.0.0".to_owned(),
            mdk_commit: "0000000".to_owned(),
        };
        let told = Arc::clone(told);
        Core::builder(
            runtime,
            about,
            Arc::new(move |event: CoreEvent| {
                let name = match event {
                    CoreEvent::PushStatusChanged(_) => "push status changed",
                    CoreEvent::PushRegistrationFailed(_) => "push registration failed",
                    _ => return,
                };
                told.lock().expect("told").push(name);
            }),
        )
    }

    /// A runtime that was never opened: what asks it anything fails.
    fn unopened() -> AppRuntime {
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        RuntimeOwner::new(MarmotHost::new(None, config))
    }

    /// Alice, over a running runtime without relays.
    struct Home {
        _turn: tokio::sync::MutexGuard<'static, ()>,
        _app_data: tempfile::TempDir,
        runtime: AppRuntime,
        alice: String,
    }

    impl Home {
        async fn new() -> Self {
            let turn = crate::accounts::testing::TURN.lock().await;
            let app_data = tempfile::tempdir().expect("temporary directory");
            let secrets = MemorySecretStore::default();
            let home = AccountHome::open_with_secret_store(
                app_data.path().join("Marmot"),
                Arc::new(secrets.clone()),
            );
            let alice = home.create_account("alice").expect("create").account_id_hex;
            let runtime: AppRuntime = RuntimeOwner::new(MarmotHost::new(
                Some(app_data.path().to_owned()),
                testing::config(Vec::new(), secrets),
            ));
            runtime.start().await.expect("start");
            Self {
                _turn: turn,
                _app_data: app_data,
                runtime,
                alice,
            }
        }
    }

    struct Phone;

    #[async_trait]
    impl Platform for Phone {
        fn phone_system(&self) -> Option<PhoneSystem> {
            Some(PhoneSystem::Android)
        }

        async fn set_appearance(&self, _: Appearance) -> bool {
            false
        }

        async fn camera_access(&self) -> CameraAccess {
            CameraAccess::Denied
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

    fn server() -> PushServerConfig {
        PushServerConfig {
            server_pubkey_hex: "73a4996bd18de19f6ac5f6ad42f5f2671eba6e5b739ea9695f07b00b0693fc04"
                .to_owned(),
            relay_hint: "wss://relay.example".to_owned(),
        }
    }

    fn code<T: std::fmt::Debug>(answer: Result<T, PushError>) -> serde_json::Value {
        serde_json::to_value(answer.expect_err("a refusal")).expect("serialise")
    }

    #[tokio::test]
    async fn a_core_that_is_given_no_push_device_has_no_push_and_says_why() {
        let told = Told::default();
        let computer = builder(unopened(), &told).build();
        let status = push_status(&computer).await.expect("status");
        assert_eq!(status.unavailable, Some(PushUnavailable::Unsupported));
        assert_eq!(status.platform, PushPlatform::Apns);
        assert_eq!(status.permission, NotificationPermission::NotDetermined);
        assert!(!status.token_received && !status.token_failed);

        // A phone's build without push names no server, and the token is for the service the app says.
        let system = Arc::new(Scripted::default());
        *system.permission.lock().expect("permission") = Permission::Denied;
        let phone = builder(unopened(), &told)
            .platform(Arc::new(Phone))
            .push_platform(PushPlatform::Fcm)
            .permission_asker(system.clone())
            .build();
        let status = push_status(&phone).await.expect("status");
        assert_eq!(status.unavailable, Some(PushUnavailable::NotConfigured));
        assert_eq!(status.platform, PushPlatform::Fcm);
        assert_eq!(status.permission, NotificationPermission::Denied);

        let none = json!({ "code": "pushUnavailable" });
        for core in [&computer, &phone] {
            let alice = || "alice".to_owned();
            assert_eq!(
                code(set_native_push_enabled(core, alice(), true).await),
                none
            );
            assert_eq!(code(push_registration(core, alice()).await), none);
            assert_eq!(code(sync_push_registration(core, alice()).await), none);
            assert_eq!(code(request_push_token(core).await), none);
            assert_eq!(code(refresh_push_token(core).await), none);
            // A token that comes anyway is nobody's.
            core.push_device_event(DeviceEvent::Token {
                token: "abc".to_owned(),
            });
            assert!(!push_status(core).await.expect("status").token_received);
        }
        assert!(system.asked().is_empty(), "nothing of this asks the user");
        assert!(told.lock().expect("told").is_empty());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn without_push_a_new_account_s_question_is_asked_once_and_its_notifications_follow_the_answer()
     {
        let home = Home::new().await;
        for (answers, on) in [(Permission::Granted, true), (Permission::Denied, false)] {
            let system = Arc::new(Scripted {
                answers,
                ..Scripted::default()
            });
            let core = builder(home.runtime.clone(), &Told::default())
                .platform(Arc::new(Phone))
                .permission_asker(system.clone())
                .build();
            // The page names the account by its id; the setup of a new one can say more than once that it is done.
            ask_to_notify(&core, home.alice.clone())
                .await
                .expect("asked");
            ask_to_notify(&core, home.alice.clone())
                .await
                .expect("asked");
            assert_eq!(system.asked(), ["ask"]);
            let settings = notification_settings(&core, home.alice.clone())
                .await
                .expect("settings");
            assert_eq!(settings.account_ref, "alice");
            assert_eq!(settings.local_notifications_enabled, on);
            assert!(!settings.native_push_enabled);
        }
        // Nobody asks on a computer, and an account that is not here is nobody's.
        let computer = builder(home.runtime.clone(), &Told::default()).build();
        ask_to_notify(&computer, home.alice.clone())
            .await
            .expect("asked");
        ask_to_notify(&computer, "nobody".to_owned())
            .await
            .expect("asked");
        let unknown = notification_settings(&computer, "nobody".to_owned()).await;
        assert_eq!(code(unknown)["code"], json!("UnknownAccount"));
        home.runtime.shut_down().await;
    }

    #[tokio::test]
    async fn with_a_device_the_status_is_the_device_s_and_the_token_it_brings_is_told() {
        let told = Told::default();
        let device = Arc::new(Scripted::default());
        let core = builder(unopened(), &told)
            .platform(Arc::new(Phone))
            .push_platform(PushPlatform::Fcm)
            .push_device(device.clone(), Some(server()))
            .build();
        let status = push_status(&core).await.expect("status");
        assert_eq!(status.unavailable, None);
        assert_eq!(status.platform, PushPlatform::Fcm);
        assert_eq!(status.permission, NotificationPermission::NotDetermined);
        assert!(!status.token_received);

        // The question first, then the system is asked for a token, which comes as an event.
        request_push_token(&core).await.expect("requested");
        assert_eq!(device.asked(), ["ask", "register"]);
        let status = push_status(&core).await.expect("status");
        assert_eq!(status.permission, NotificationPermission::Granted);
        assert!(!status.token_received);
        core.push_device_event(DeviceEvent::Token {
            token: "abc".to_owned(),
        });
        assert!(push_status(&core).await.expect("status").token_received);
        core.push_device_event(DeviceEvent::TokenFailed);
        assert!(push_status(&core).await.expect("status").token_failed);
        let told = told.lock().expect("told").clone();
        assert_eq!(told[..2], ["push status changed", "push status changed"]);
    }

    /// What `Core::start` starts for push (the flow's own tests are in `notify::push::flow`).
    #[tokio::test(flavor = "multi_thread")]
    async fn on_a_phone_the_registrations_follow_the_runtime_and_on_a_computer_nothing_does() {
        let home = Home::new().await;
        let with = |device: &Arc<Scripted>| {
            builder(home.runtime.clone(), &Told::default())
                .push_platform(PushPlatform::Fcm)
                .push_device(device.clone(), Some(server()))
        };
        let quiet = Arc::new(Scripted::default());
        let computer = with(&quiet).build();
        computer.start();
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        assert!(quiet.asked().is_empty(), "a computer has no push service");

        // The runtime runs, so the registrations are looked at: nobody here wants push, and FCM is told to make no
        // token by itself.
        let device = Arc::new(Scripted::default());
        let phone = with(&device).platform(Arc::new(Phone)).build();
        phone.start();
        let looked = async {
            while device.asked().is_empty() {
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        };
        tokio::time::timeout(std::time::Duration::from_secs(30), looked)
            .await
            .expect("a look at the registrations");
        assert_eq!(device.asked(), ["auto init off"]);
        home.runtime.shut_down().await;
    }

    #[tokio::test]
    async fn a_device_that_lacks_something_for_push_says_what_and_a_refusal_is_one() {
        let told = Told::default();
        for (lacks, says) in [
            (Unavailable::Unsupported, PushUnavailable::Unsupported),
            (
                Unavailable::GooglePlayServices,
                PushUnavailable::GooglePlayServices,
            ),
            (Unavailable::Firebase, PushUnavailable::Firebase),
        ] {
            let device = Arc::new(Scripted {
                unavailable: Some(lacks),
                ..Scripted::default()
            });
            let core = builder(unopened(), &told)
                .push_device(device.clone(), Some(server()))
                .build();
            let status = push_status(&core).await.expect("status");
            assert_eq!(status.unavailable, Some(says));
            let refused = set_native_push_enabled(&core, "alice".to_owned(), true).await;
            assert_eq!(code(refused), json!({ "code": "pushUnavailable" }));
            assert!(
                device.asked().is_empty(),
                "the user is not asked for nothing"
            );
        }
        // A build that names no server: the device could, the app cannot.
        let core = builder(unopened(), &told)
            .push_device(Arc::new(Scripted::default()), None)
            .build();
        let status = push_status(&core).await.expect("status");
        assert_eq!(status.unavailable, Some(PushUnavailable::NotConfigured));
        let refused = set_native_push_enabled(&core, "alice".to_owned(), true).await;
        assert_eq!(code(refused), json!({ "code": "pushNotConfigured" }));

        // The user says no: no token is asked for.
        let device = Arc::new(Scripted {
            answers: Permission::Denied,
            ..Scripted::default()
        });
        let core = builder(unopened(), &told)
            .push_device(device.clone(), Some(server()))
            .build();
        let denied = json!({ "code": "permissionDenied" });
        assert_eq!(code(request_push_token(&core).await), denied);
        assert_eq!(code(refresh_push_token(&core).await), denied);
        assert_eq!(device.asked(), ["ask"]);
    }
}

#[cfg(test)]
#[path = "notifications_tests.rs"]
mod command_tests;
