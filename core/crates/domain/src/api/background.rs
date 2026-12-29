// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/NotificationDeliveryController.kt
// (setBackgroundConnectionEnabled)
//! The background connection on Android. See plugins/background/README.md.

pub use crate::notify::background::{BackgroundConnection, BackgroundError};
use crate::{Core, notify::background::delivery};

crate::api! { $ background as background_api;
    /// The device's background connection. Unavailable everywhere but on Android.
    async fn background_connection(core) -> Result<BackgroundConnection, BackgroundError>;

    /// Turns it on or off for the device. Turning it on needs the active account, whose local notifications it turns on,
    /// and the permission to notify, which it does not ask for.
    async fn set_background_connection_enabled(core, account_ref: Option<String>, enabled: bool)
        -> Result<BackgroundConnection, BackgroundError>;
}

pub async fn background_connection(core: &Core) -> Result<BackgroundConnection, BackgroundError> {
    core.background().status().await
}

pub async fn set_background_connection_enabled(
    core: &Core,
    account_ref: Option<String>,
    enabled: bool,
) -> Result<BackgroundConnection, BackgroundError> {
    delivery::set_enabled(
        core.background(),
        core.push(),
        account_ref.as_deref(),
        enabled,
    )
    .await
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use marmot_account::AccountHome;
    use serde_json::json;

    use super::*;
    use crate::{
        CoreBuilder,
        api::{
            app::AppInfo,
            notifications::{notification_settings, set_local_notifications_enabled},
        },
        notify::background::{BackgroundConnectionStop, BackgroundErrorCode},
        ports::{CoreEvent, background::testing::Scripted},
        runtime::{
            AppRuntime, MarmotHost, RuntimeOwner,
            testing::{self, MemorySecretStore},
        },
    };

    /// The stops the core told of.
    type Told = Arc<Mutex<Vec<BackgroundConnectionStop>>>;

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
                if let CoreEvent::BackgroundConnectionChanged(changed) = event {
                    told.lock().expect("told").push(changed.stop);
                }
            }),
        )
    }

    fn unopened() -> AppRuntime {
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        RuntimeOwner::new(MarmotHost::new(None, config))
    }

    fn code(answer: Result<BackgroundConnection, BackgroundError>) -> BackgroundErrorCode {
        answer.expect_err("a refusal").code
    }

    #[tokio::test]
    async fn a_core_that_is_given_no_service_has_no_background_connection() {
        let core = builder(unopened(), &Told::default()).build();
        assert_eq!(
            background_connection(&core).await,
            Ok(BackgroundConnection::UNAVAILABLE)
        );
        let on = set_background_connection_enabled(&core, Some("alice".to_owned()), true).await;
        assert!(on.is_err(), "there is nothing to turn on");
        let off = set_background_connection_enabled(&core, Some("alice".to_owned()), false).await;
        assert_eq!(code(off), BackgroundErrorCode::BackgroundUnavailable);
        assert_eq!(
            serde_json::to_value(off.expect_err("a refusal")).expect("serialise"),
            json!({ "code": "backgroundUnavailable" })
        );
    }

    #[tokio::test]
    async fn the_service_is_not_asked_before_there_is_an_account_and_the_permission() {
        let phone = Arc::new(Scripted {
            notifications_allowed: false,
            ..Scripted::default()
        });
        let core = builder(unopened(), &Told::default())
            .background(phone.clone())
            .build();
        let status = background_connection(&core).await.expect("status");
        assert!(status.available && !status.enabled && !status.notifications_allowed);
        for nobody in [None, Some(String::new())] {
            let refused = set_background_connection_enabled(&core, nobody, true).await;
            assert_eq!(code(refused), BackgroundErrorCode::NoActiveAccount);
        }
        let refused =
            set_background_connection_enabled(&core, Some("alice".to_owned()), true).await;
        assert_eq!(
            code(refused),
            BackgroundErrorCode::NotificationPermissionNeeded
        );
        assert!(phone.asked().is_empty());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn turning_it_on_turns_the_account_s_notifications_on_and_it_goes_when_they_do() {
        let _turn = crate::accounts::testing::TURN.lock().await;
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
        let phone = Arc::new(Scripted::default());
        let core = builder(runtime.clone(), &Told::default())
            .background(phone.clone())
            .build();
        let local = || async {
            let settings = notification_settings(&core, alice.clone()).await;
            settings.expect("settings").local_notifications_enabled
        };

        // Off while the connection is off: the service is left alone.
        set_local_notifications_enabled(&core, alice.clone(), false)
            .await
            .expect("off");
        assert!(!local().await && phone.asked().is_empty());

        let status = set_background_connection_enabled(&core, Some(alice.clone()), true).await;
        assert!(status.expect("on").enabled);
        assert!(local().await, "the account's notifications came with it");
        assert_eq!(phone.asked(), [true]);

        // The account's notifications are turned off: the connection goes with them, and does not come back with them.
        set_local_notifications_enabled(&core, alice.clone(), false)
            .await
            .expect("off");
        assert_eq!(phone.asked(), [true, false]);
        assert!(!background_connection(&core).await.expect("status").enabled);
        set_local_notifications_enabled(&core, alice.clone(), true)
            .await
            .expect("on");
        assert_eq!(phone.asked(), [true, false]);

        // Android does not take the service: a failure, and the choice is off.
        let blocked = Arc::new(Scripted {
            takes_start: false,
            ..Scripted::default()
        });
        let core = builder(runtime.clone(), &Told::default())
            .background(blocked.clone())
            .build();
        let refused = set_background_connection_enabled(&core, Some(alice.clone()), true).await;
        assert_eq!(code(refused), BackgroundErrorCode::ForegroundServiceBlocked);
        assert!(!background_connection(&core).await.expect("status").enabled);
        runtime.shut_down().await;
    }

    #[tokio::test]
    async fn a_connection_that_turned_off_by_itself_is_told_with_its_reason() {
        let told = Told::default();
        let core = builder(unopened(), &told).build();
        core.background_stopped(BackgroundConnectionStop::StartRejected);
        core.background_stopped(BackgroundConnectionStop::Exhausted);
        assert_eq!(
            *told.lock().expect("told"),
            [
                BackgroundConnectionStop::StartRejected,
                BackgroundConnectionStop::Exhausted
            ]
        );
    }
}
