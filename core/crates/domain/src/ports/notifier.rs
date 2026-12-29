// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (what a notification carries,
// messageNotificationCategory) and Core/AppState+NotificationActions.swift (NotificationActionBackgroundBudget), as the
// notify plugin's native sides read and write them
//! What a phone's notification is made of, and what the phone says about one: the types the rules of
//! `notify::presenter` and `notify::actions` are written in. The notify plugin's native sides have types of the same
//! shape, and the app converts between the two.

use crate::ipc::redact;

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
