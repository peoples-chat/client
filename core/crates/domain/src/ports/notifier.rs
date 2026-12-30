// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (what a notification carries,
// messageNotificationCategory) and Core/AppState+NotificationActions.swift (NotificationActionBackgroundBudget), as the
// notify plugin's native sides read and write them
//! A phone's notifications: showing one, taking one away, the badge of the app's icon, the system's permission and
//! its settings. Which is shown, and when one goes, is decided in `notify::presenter`, `notify::actions` and
//! `notify::local`.
//!
//! Here too what a notification is made of, and what the phone says about one. The notify plugin's native sides have
//! types of the same shape, and the app converts between the two.

use async_trait::async_trait;

use super::push::Permission;
use crate::ipc::redact;

/// What the phone tells of its notifications, on any thread.
pub type Heard = Box<dyn Fn(NotifierEvent) + Send + Sync>;

#[async_trait]
pub trait Notifier: Send + Sync {
    /// Shows it, at once or after its delay. False when the phone refused it. Not being allowed to notify is no
    /// refusal: nothing is shown, and that is all.
    async fn show(&self, notification: LocalNotification) -> bool;

    /// Takes away those that wait for their delay.
    async fn remove_pending(&self, ids: Vec<String>);

    /// The notifications in the system's list. None when the system did not say.
    async fn delivered(&self) -> Option<Vec<Delivered>>;

    /// Takes them out of the system's list.
    async fn remove_delivered(&self, ids: Vec<String>);

    /// The number on the app's icon; zero clears it. False when the system refused it, as it does when the user
    /// turned badges off.
    async fn set_badge_count(&self, count: u32) -> bool;

    /// The words of a message notification's actions. Before the first notification, so that it offers them.
    async fn register_actions(&self, titles: ActionTitles);

    /// The action `id` is done: the system gets back the time it gave for it.
    async fn action_done(&self, id: String, succeeded: bool);

    /// Whether the system lets the app notify, as it says now, without asking. None when it did not answer.
    async fn permission(&self) -> Option<Permission>;

    /// Opens the system's notification settings of the app. False when the system refused.
    async fn open_settings(&self) -> bool;

    /// From now on `heard` is told what the user does with a notification. Once.
    async fn listen(&self, heard: Heard);
}

/// What the user did with a notification.
#[derive(Clone, Debug, PartialEq)]
pub enum NotifierEvent {
    /// They opened it.
    Tapped { route: Route },
    /// They chose one of its actions. The system waits for `Notifier::action_done` with this `id`.
    Action {
        id: String,
        kind: ActionKind,
        route: Route,
        /// What they wrote, for a reply.
        text: Option<String>,
        context: ActionContext,
        /// The seconds the system leaves the app in the background, where it says (iOS).
        background_time_remaining: Option<f64>,
    },
}

/// Shows a notification without the page: in an Android process the background connection started, before any
/// activity, as White Noise's service shows them from the process's own state.
pub trait ProcessPoster: Send + Sync {
    /// False when the phone refused it. Not being allowed to notify is no refusal: nothing is shown, and that is all.
    fn show(&self, notification: LocalNotification) -> bool;
}

/// Where a tap goes, as the notification carries it. The same keys as White Noise's, so what the notification extension
/// shows is read back the same way.
#[derive(Clone, PartialEq, Eq, Hash)]
pub struct Route {
    pub account_ref: String,
    pub group_id_hex: String,
    pub notification_key: String,
    pub message_id_hex: Option<String>,
}
redact!(Route);

/// One notification to show. One with the id of a pending or delivered one replaces it.
#[derive(Clone, PartialEq, Eq)]
pub struct LocalNotification {
    pub id: String,
    /// Notifications of one conversation are grouped under this.
    pub thread_id: String,
    pub title: String,
    pub body: String,
    /// Shown after this long; 0 is at once. A pending one is replaced as a delivered one is.
    pub delay_ms: u32,
    /// When it happened, in Unix milliseconds.
    pub timestamp_ms: u64,
    pub route: Route,
    /// The receiving account.
    pub account_id_hex: String,
    pub is_mention: bool,
    /// A message's notification (White Noise's category `dm_message_actions`): reading the chat takes it away. With a
    /// message id it offers Reply and Mark as read, in the words of `ActionTitles`.
    pub is_message: bool,
    /// The notice that an action failed (White Noise's disposition `action_failure`): shown also while the app is in front,
    /// and never taken away by a read.
    pub is_action_failure: bool,
    /// Whether it is one conversation of several people. Android names the chat on the lock screen only then.
    pub is_group_conversation: bool,
    /// What the lock screen shows on Android: the generic words.
    pub public_title: String,
    pub public_body: String,
    /// Android's channel, which the user can turn off or change in the system's settings. Made at its first use.
    pub channel_id: String,
    pub channel_name: String,
}
redact!(LocalNotification);

/// A notification in the system's list.
#[derive(Clone, PartialEq, Eq)]
pub struct Delivered {
    pub id: String,
    /// None for one without the keys, such as one of another app version.
    pub route: Option<Route>,
    pub is_message: bool,
    /// The notice that an action failed: it is never taken away by a read.
    pub is_action_failure: bool,
}
redact!(Delivered);

/// The words of a message notification's actions (White Noise's `messageNotificationCategory`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ActionTitles {
    /// "Reply".
    pub reply: String,
    /// "Send": the button of the reply's text field (iOS).
    pub send: String,
    /// "Message": the reply's empty text field.
    pub placeholder: String,
    /// "Mark as read".
    pub mark_read: String,
    /// "Open the chat to try again.": what Android says when an action comes while the app is not running.
    pub open_chat_to_try_again: String,
}

/// Which action of a message notification the user chose.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ActionKind {
    Reply,
    MarkRead,
}

/// Where the app was when the action came, for its time budget (White Noise's `NotificationActionBackgroundBudget`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ActionContext {
    /// The app is in front.
    Foreground,
    /// The app went to the background after it was in front.
    Background,
    /// The system started the app for the action, without showing it.
    ColdBackgroundLaunch,
}

/// A phone that shows what it is given, answers as it was told to, and keeps what it was asked.
#[cfg(any(test, feature = "test-support"))]
pub mod testing {
    use std::sync::{Mutex, PoisonError};

    use super::*;

    /// One thing the phone was asked to do.
    #[derive(Clone, Debug, PartialEq, Eq)]
    pub enum Asked {
        Show(String),
        RemovePending(Vec<String>),
        RemoveDelivered(Vec<String>),
        Badge(u32),
        RegisterActions,
        ActionDone(String, bool),
        OpenSettings,
        Listen,
    }

    /// As it is made: it shows everything, nothing is in its list, and it does not answer about the permission.
    #[derive(Default)]
    pub struct Scripted {
        /// It refuses every notification.
        pub refuses: bool,
        pub permission: Option<Permission>,
        pub opens_settings: bool,
        /// What is in the system's list.
        pub delivered: Mutex<Vec<Delivered>>,
        pub shown: Mutex<Vec<LocalNotification>>,
        /// What it was asked, in that order.
        pub asked: Mutex<Vec<Asked>>,
        /// Who listens: see `tell`.
        pub heard: Mutex<Option<Heard>>,
    }

    impl Scripted {
        pub fn asked(&self) -> Vec<Asked> {
            self.asked
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .clone()
        }

        pub fn shown(&self) -> Vec<LocalNotification> {
            self.shown
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .clone()
        }

        /// The user does something with a notification. False when nobody listens yet.
        pub fn tell(&self, event: NotifierEvent) -> bool {
            let heard = self.heard.lock().unwrap_or_else(PoisonError::into_inner);
            heard.as_ref().is_some_and(|heard| {
                heard(event);
                true
            })
        }

        fn note(&self, asked: Asked) {
            self.asked
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push(asked);
        }
    }

    #[async_trait]
    impl Notifier for Scripted {
        async fn show(&self, notification: LocalNotification) -> bool {
            self.note(Asked::Show(notification.id.clone()));
            if self.refuses {
                return false;
            }
            self.shown
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push(notification);
            true
        }

        async fn remove_pending(&self, ids: Vec<String>) {
            self.note(Asked::RemovePending(ids));
        }

        async fn delivered(&self) -> Option<Vec<Delivered>> {
            Some(
                self.delivered
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .clone(),
            )
        }

        async fn remove_delivered(&self, ids: Vec<String>) {
            self.note(Asked::RemoveDelivered(ids));
        }

        async fn set_badge_count(&self, count: u32) -> bool {
            self.note(Asked::Badge(count));
            true
        }

        async fn register_actions(&self, _titles: ActionTitles) {
            self.note(Asked::RegisterActions);
        }

        async fn action_done(&self, id: String, succeeded: bool) {
            self.note(Asked::ActionDone(id, succeeded));
        }

        async fn permission(&self) -> Option<Permission> {
            self.permission
        }

        async fn open_settings(&self) -> bool {
            self.note(Asked::OpenSettings);
            self.opens_settings
        }

        async fn listen(&self, heard: Heard) {
            self.note(Asked::Listen);
            *self.heard.lock().unwrap_or_else(PoisonError::into_inner) = Some(heard);
        }
    }
}
