// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (present, the tap, the read
// cleanup, the failure toast) and Core/NotificationCoordinator.swift (the subscription, its retries from one second to
// a minute, "Notifications unavailable" once until an update comes)
//! The plugin `notify` while the app runs on a phone: MDK's notifications become the phone's, a read takes them away,
//! and a tap opens its chat. See plugins/notify/README.md.

pub(crate) mod badge;
pub mod presenter;

use std::{
    collections::HashSet,
    sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};
use tauri_plugin_notify::{NativeEvent, NotifyExt};
use tauri_specta::Event;

use crate::{
    notify::{NotificationFocus, NotificationRoute, preferences::PreferencesSnapshot},
    runtime::{AppRuntime, RuntimePhase},
    subscriptions::{Received, SubscriptionSource},
    wake::StorageReads,
};
use presenter::{Presenter, delivered_after_read, route_of};

/// The first wait before the subscription is tried again, and the longest.
const RETRY_FIRST: Duration = Duration::from_secs(1);
const RETRY_LAST: Duration = Duration::from_secs(60);

/// The user opened a notification. `takeNotificationRoutes` has where it goes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct NotificationOpened {}

/// Something the user is told about, in a toast.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum NotificationProblemKind {
    /// MDK's notifications could not be followed. Sent once until one comes again.
    Unavailable,
    /// The phone did not take a notification.
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct NotificationProblem {
    pub kind: NotificationProblemKind,
}

/// What the notifications keep while the app runs. Until `launch` on a phone, the phone is told nothing: so on a desktop
/// system, and in tests.
#[derive(Clone, Default)]
pub struct LocalNotifications {
    presenter: Arc<Mutex<Presenter>>,
    app: Arc<OnceLock<AppHandle>>,
}

impl LocalNotifications {
    pub(crate) fn presenter(&self) -> MutexGuard<'_, Presenter> {
        self.presenter
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn take_routes(&self) -> Vec<NotificationRoute> {
        self.presenter().take_routes()
    }

    /// MDK confirmed a read of `message_id_hex` in a chat of the account: its notifications that are read go.
    pub(crate) fn after_read(
        &self,
        account_ref: String,
        group_id_hex: String,
        message_id_hex: String,
        still_has_unread: Option<bool>,
    ) {
        let Some(app) = self.app.get().cloned() else {
            return;
        };
        let read = HashSet::from([message_id_hex]);
        let pending = self.presenter().pending_after_read(
            &account_ref,
            &group_id_hex,
            &read,
            still_has_unread,
        );
        tauri::async_runtime::spawn(async move {
            let notify = app.notify();
            if !pending.is_empty() {
                let _ = notify.remove_pending(pending).await;
            }
            let Ok(delivered) = notify.delivered().await else {
                return;
            };
            let ids = delivered_after_read(
                &delivered,
                &account_ref,
                &group_id_hex,
                &read,
                still_has_unread == Some(false),
            );
            if !ids.is_empty() {
                let _ = notify.remove_delivered(ids).await;
            }
        });
    }

    /// An account signs out or is removed.
    pub(crate) fn account_left(&self, account_ref: &str) {
        let pending = self.presenter().account_left(account_ref);
        self.remove_pending(pending);
    }

    /// The device's preview mode changed.
    pub(crate) fn preview_changed(&self) {
        let pending = self.presenter().preview_changed();
        self.remove_pending(pending);
    }

    /// The page says which chat is on screen, and whether the app is.
    pub(crate) fn set_focus(&self, focus: NotificationFocus) {
        let pending = self.presenter().set_focus(focus);
        self.remove_pending(pending);
    }

    fn remove_pending(&self, ids: Vec<String>) {
        let Some(app) = self.app.get().cloned() else {
            return;
        };
        if ids.is_empty() {
            return;
        }
        tauri::async_runtime::spawn(async move {
            let _ = app.notify().remove_pending(ids).await;
        });
    }
}

/// Follows MDK's notifications and the taps, on a phone. A desktop system's are the desktop integration's.
pub(crate) fn launch(app: &AppHandle) {
    if cfg!(desktop) {
        return;
    }
    let _ = app.state::<LocalNotifications>().app.set(app.clone());
    // The app icon's badge, where the phone has one.
    tauri::async_runtime::spawn(badge::follow(app.clone()));
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let runtime = tokio::runtime::Handle::current();
        let taps = handle.clone();
        // Taps come on the plugin's threads, which are not in the Tokio runtime.
        let on_event = move |event: NativeEvent| {
            let _inside = runtime.enter();
            match event {
                NativeEvent::Tapped { route } => {
                    taps.state::<LocalNotifications>()
                        .presenter()
                        .tapped(route_of(route));
                    // The only failure is a window that is closing, which needs no event.
                    let _ = NotificationOpened {}.emit(&taps);
                }
            }
        };
        // Without it a tap opens the app but not the chat.
        let _ = handle.notify().listen(on_event).await;
        follow(handle).await;
    });
}

/// Subscribes while the runtime runs, and again after a failure, waiting longer each time.
async fn follow(app: AppHandle) {
    let runtime = app.state::<AppRuntime>().inner().clone();
    let mut states = runtime.subscribe();
    let mut retry = RETRY_FIRST;
    let mut told = false;
    loop {
        while states.borrow_and_update().phase != RuntimePhase::Running {
            if states.changed().await.is_err() {
                return;
            }
        }
        let opened = runtime
            .lease()
            .ok()
            .map(|lease| lease.runtime.subscribe_notifications());
        let failed = match opened {
            // Not running any more: wait for it.
            None => continue,
            Some(Err(_)) => true,
            Some(Ok(mut subscription)) => loop {
                match SubscriptionSource::recv(&mut subscription).await {
                    Received::Item(update) => {
                        retry = RETRY_FIRST;
                        told = false;
                        present(&app, update).await;
                    }
                    Received::Failed(_) => {}
                    // The runtime stops: the phase changes at once.
                    Received::Ended(None) => break false,
                    Received::Ended(Some(_)) => break true,
                }
            },
        };
        if failed && !told {
            told = true;
            let _ = NotificationProblem {
                kind: NotificationProblemKind::Unavailable,
            }
            .emit(&app);
        }
        tokio::select! {
            () = tokio::time::sleep(retry) => {}
            changed = states.changed() => if changed.is_err() { return },
        }
        retry = (retry * 2).min(RETRY_LAST);
    }
}

async fn present(app: &AppHandle, update: marmot_app::NotificationUpdate) {
    let Ok(lease) = app.state::<AppRuntime>().lease() else {
        return;
    };
    let open = crate::runtime::OpenRuntime::clone(&lease);
    drop(lease);
    let preferences = crate::notify::state::store(app.state::<AppRuntime>().inner())
        .map_or(PreferencesSnapshot(None), |store| store.snapshot());
    let notifications = app.state::<LocalNotifications>().inner().clone();
    // MDK's reads touch storage.
    let decided = tokio::task::spawn_blocking(move || {
        let reads = StorageReads::new(&open);
        notifications
            .presenter()
            .present(&update, &preferences, &reads, now_ms())
    })
    .await;
    let Ok(Some(notification)) = decided else {
        return;
    };
    if app.notify().show(notification).await.is_err() {
        let _ = NotificationProblem {
            kind: NotificationProblemKind::Failed,
        }
        .emit(app);
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| {
            i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A desktop system and the tests never launch it: the hooks then only keep their state.
    #[test]
    fn before_launch_the_hooks_tell_the_phone_nothing_and_keep_taps() {
        let notifications = LocalNotifications::default();
        notifications.after_read("me".into(), "g1".into(), "m1".into(), Some(false));
        notifications.account_left("me");
        notifications.set_focus(NotificationFocus {
            app_active: true,
            account_ref: Some("me".into()),
            group_id_hex: Some("g1".into()),
        });
        assert!(notifications.take_routes().is_empty());
        notifications.presenter().tapped(NotificationRoute {
            account_ref: "me".into(),
            group_id_hex: "g1".into(),
            notification_key: "k".into(),
            message_id_hex: None,
        });
        assert_eq!(notifications.take_routes().len(), 1);
    }
}
