// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/NotificationDeliveryController.kt
// (setBackgroundConnectionEnabled, onBackgroundConnectionStartRejected, onBackgroundConnectionRuntimeExhausted)
//! The rules of turning the background connection on and off. Turning it on needs an account, the permission to notify,
//! and the account's local notifications, which it turns on if they are off. If Android does not take the service, the
//! choice is off again.

use std::future::Future;

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::notify::push::AppPush;
/// What the device keeps and does: the port, which the app implements over the background plugin, or a fake.
pub use crate::ports::background::Background as Device;

/// The background connection of this device.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundConnection {
    /// Only Android has one. Elsewhere the rest is false.
    pub available: bool,
    pub enabled: bool,
    pub notifications_allowed: bool,
}

impl BackgroundConnection {
    pub const UNAVAILABLE: Self = Self {
        available: false,
        enabled: false,
        notifications_allowed: false,
    };
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum BackgroundErrorCode {
    /// Not Android.
    BackgroundUnavailable,
    NoActiveAccount,
    NotificationPermissionNeeded,
    /// The account's local notifications were off and could not be turned on.
    NotificationsNotEnabled,
    /// Android did not take the foreground service.
    ForegroundServiceBlocked,
}

/// Why the background connection could not be changed. `{ code }`, like every error.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
pub struct BackgroundError {
    pub code: BackgroundErrorCode,
}

impl From<BackgroundErrorCode> for BackgroundError {
    fn from(code: BackgroundErrorCode) -> Self {
        Self { code }
    }
}

/// Why the choice turned off by itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum BackgroundConnectionStop {
    /// Android refused the foreground service the user turned on. The user is told.
    StartRejected,
    /// The runtime would not start in the service. Nothing is said, as in White Noise.
    Exhausted,
}

/// The background connection changed without being asked: read it again.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct BackgroundConnectionChanged {
    pub stop: BackgroundConnectionStop,
}

/// The account's own switch for local notifications.
pub(crate) trait LocalNotifications: Send + Sync {
    fn enabled(&self, account_ref: &str) -> impl Future<Output = Result<bool, ()>> + Send;
    fn enable(&self, account_ref: &str) -> impl Future<Output = Result<(), ()>> + Send;
}

/// The account's local notifications, through what push offers with and without a device.
impl LocalNotifications for AppPush {
    async fn enabled(&self, account_ref: &str) -> Result<bool, ()> {
        let settings = self.settings(account_ref).await.map_err(|_| ())?;
        Ok(settings.local_notifications_enabled)
    }

    async fn enable(&self, account_ref: &str) -> Result<(), ()> {
        self.set_local(account_ref, true)
            .await
            .map(|_| ())
            .map_err(|_| ())
    }
}

pub(crate) async fn set_enabled(
    device: &(impl Device + ?Sized),
    notifications: &impl LocalNotifications,
    account_ref: Option<&str>,
    enabled: bool,
) -> Result<BackgroundConnection, BackgroundError> {
    let account = account_ref
        .filter(|account| !account.is_empty())
        .ok_or(BackgroundErrorCode::NoActiveAccount)?;
    let status = device.status().await?;
    if enabled {
        if !status.notifications_allowed {
            return Err(BackgroundErrorCode::NotificationPermissionNeeded.into());
        }
        // A read that fails counts as off: turning on what is on already does no harm.
        if !notifications.enabled(account).await.unwrap_or(false) {
            notifications
                .enable(account)
                .await
                .map_err(|()| BackgroundErrorCode::NotificationsNotEnabled)?;
        }
    }
    let started = device.set_enabled(enabled).await?;
    if enabled && !started {
        return Err(BackgroundErrorCode::ForegroundServiceBlocked.into());
    }
    device.status().await
}

/// The account's local notifications were turned off: the background connection goes with them, as in White Noise.
pub(crate) async fn local_notifications_turned_off(device: &(impl Device + ?Sized)) {
    if device.status().await.is_ok_and(|status| status.enabled) {
        let _ = device.set_enabled(false).await;
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;

    struct FakeDevice {
        allowed: bool,
        takes_start: bool,
        enabled: Mutex<bool>,
        calls: Mutex<Vec<bool>>,
    }

    impl FakeDevice {
        fn new(allowed: bool, takes_start: bool) -> Self {
            Self {
                allowed,
                takes_start,
                enabled: Mutex::new(true),
                calls: Mutex::new(Vec::new()),
            }
        }
    }

    #[async_trait::async_trait]
    impl Device for FakeDevice {
        async fn status(&self) -> Result<BackgroundConnection, BackgroundError> {
            Ok(BackgroundConnection {
                available: true,
                enabled: *self.enabled.lock().unwrap(),
                notifications_allowed: self.allowed,
            })
        }

        async fn set_enabled(&self, enabled: bool) -> Result<bool, BackgroundError> {
            self.calls.lock().unwrap().push(enabled);
            let started = enabled && self.takes_start;
            // As the plugin does: a start Android did not take leaves the choice off.
            *self.enabled.lock().unwrap() = started;
            Ok(started)
        }
    }

    struct FakeNotifications {
        on: Mutex<bool>,
        enabling_fails: bool,
        enabled_for: Mutex<Vec<String>>,
    }

    impl FakeNotifications {
        fn new(on: bool, enabling_fails: bool) -> Self {
            Self {
                on: Mutex::new(on),
                enabling_fails,
                enabled_for: Mutex::new(Vec::new()),
            }
        }
    }

    impl LocalNotifications for FakeNotifications {
        async fn enabled(&self, _account_ref: &str) -> Result<bool, ()> {
            Ok(*self.on.lock().unwrap())
        }

        async fn enable(&self, account_ref: &str) -> Result<(), ()> {
            if self.enabling_fails {
                return Err(());
            }
            self.enabled_for
                .lock()
                .unwrap()
                .push(account_ref.to_owned());
            *self.on.lock().unwrap() = true;
            Ok(())
        }
    }

    fn run<T>(future: impl Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("a runtime")
            .block_on(future)
    }

    fn code(result: Result<BackgroundConnection, BackgroundError>) -> BackgroundErrorCode {
        result.expect_err("a failure").code
    }

    #[test]
    fn turning_it_on_needs_an_account() {
        let device = FakeDevice::new(true, true);
        let notifications = FakeNotifications::new(true, false);
        for account in [None, Some("")] {
            let result = run(set_enabled(&device, &notifications, account, true));
            assert_eq!(code(result), BackgroundErrorCode::NoActiveAccount);
        }
        assert!(device.calls.lock().unwrap().is_empty());
    }

    #[test]
    fn turning_it_on_needs_the_permission_to_notify_and_asks_for_nothing() {
        let device = FakeDevice::new(false, true);
        let notifications = FakeNotifications::new(true, false);
        let result = run(set_enabled(&device, &notifications, Some("me"), true));
        assert_eq!(
            code(result),
            BackgroundErrorCode::NotificationPermissionNeeded
        );
        assert!(device.calls.lock().unwrap().is_empty());
    }

    #[test]
    fn turning_it_off_needs_no_permission() {
        let device = FakeDevice::new(false, true);
        let notifications = FakeNotifications::new(false, false);
        let status = run(set_enabled(&device, &notifications, Some("me"), false)).expect("off");
        assert!(!status.enabled);
        assert_eq!(*device.calls.lock().unwrap(), [false]);
        assert!(notifications.enabled_for.lock().unwrap().is_empty());
    }

    #[test]
    fn turning_it_on_turns_the_account_s_local_notifications_on() {
        let device = FakeDevice::new(true, true);
        let notifications = FakeNotifications::new(false, false);
        let status = run(set_enabled(&device, &notifications, Some("me"), true)).expect("on");
        assert!(status.enabled);
        assert_eq!(*notifications.enabled_for.lock().unwrap(), ["me"]);
        assert_eq!(*device.calls.lock().unwrap(), [true]);
    }

    #[test]
    fn local_notifications_that_cannot_be_turned_on_leave_the_connection_alone() {
        let device = FakeDevice::new(true, true);
        let notifications = FakeNotifications::new(false, true);
        let result = run(set_enabled(&device, &notifications, Some("me"), true));
        assert_eq!(code(result), BackgroundErrorCode::NotificationsNotEnabled);
        assert!(device.calls.lock().unwrap().is_empty());
    }

    #[test]
    fn a_start_android_does_not_take_is_a_failure_and_the_choice_is_off() {
        let device = FakeDevice::new(true, false);
        let notifications = FakeNotifications::new(true, false);
        let result = run(set_enabled(&device, &notifications, Some("me"), true));
        assert_eq!(code(result), BackgroundErrorCode::ForegroundServiceBlocked);
        assert!(!*device.enabled.lock().unwrap());
    }

    #[test]
    fn errors_and_events_are_what_the_page_reads() {
        assert_eq!(
            serde_json::to_value(BackgroundError::from(
                BackgroundErrorCode::ForegroundServiceBlocked
            ))
            .unwrap(),
            serde_json::json!({ "code": "foregroundServiceBlocked" })
        );
        assert_eq!(
            serde_json::to_value(BackgroundConnectionChanged {
                stop: BackgroundConnectionStop::StartRejected
            })
            .unwrap(),
            serde_json::json!({ "stop": "startRejected" })
        );
    }
}
