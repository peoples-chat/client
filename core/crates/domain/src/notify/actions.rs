// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/NotificationActionRouting.swift (which response is
// which operation, the reply's text), Core/AppState+NotificationActions.swift (performNotificationAction, the deadline of
// 20 seconds, NotificationActionBackgroundBudget), Core/AppNotifications.swift (messageNotificationCategory,
// presentNotificationActionFailure, removeDeliveredNotification), whitenoise-ios/Shared/NotificationActionCategory.swift,
// Conversation/OutgoingSendSizeRejection.swift (admitsText, the "Message too long" notice) and Shared/ContentSanitizer.swift
// (maxMessageLength)
//! A message notification's actions, Reply and Mark as read, decided without the phone: which response is which
//! operation, how long it may take, what it does with MDK, and what the user is told when it fails. `mod.rs` carries it
//! out. See plugins/notify/README.md.

use std::{
    future::Future,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use unicode_segmentation::UnicodeSegmentation;

use super::presenter::NotificationChannel;
use crate::{
    ipc::redact,
    notify::projection::generic_content_text,
    ports::notifier::{ActionContext, ActionKind, ActionTitles, LocalNotification, Route},
};

/// Characters as the reader counts them. A longer reply is refused, never shortened (White Noise's
/// `ContentSanitizer.maxMessageLength`, as the composer's `src/features/conversation/composer/sizeLimit.ts`).
pub const MAX_MESSAGE_LENGTH: usize = 8_000;
/// How long one action may take: `runNotificationAction`'s deadline.
pub const ACTION_DEADLINE: Duration = Duration::from_secs(20);
/// Kept for closing the storage before the system's background time ends.
pub const STORAGE_CLOSE_RESERVE_SECONDS: f64 = 6.0;
/// Less time than this for the work itself, and the action is not tried.
pub const MINIMUM_WORK_SECONDS: f64 = 1.0;
/// A start by the system without a screen can report an unbounded time though it grants about 25 to 30 seconds.
pub const COLD_LAUNCH_MAXIMUM_WORK_SECONDS: f64 = 18.0;
/// White Noise's batched notifications of a chat. The exact-message cleanup leaves them to the read.
const BATCH_PREFIX: &str = "foreground-chat:";

/// The words of the actions. English, as everything the phone is told (see docs/notifications.md).
pub fn action_titles() -> ActionTitles {
    ActionTitles {
        reply: "Reply".to_owned(),
        send: "Send".to_owned(),
        placeholder: "Message".to_owned(),
        mark_read: "Mark as read".to_owned(),
        open_chat_to_try_again: ActionFailure::OPEN_CHAT_TO_TRY_AGAIN.to_owned(),
    }
}

/// What a response comes to.
#[derive(Clone, PartialEq, Eq)]
pub enum Operation {
    Reply {
        route: Route,
        text: String,
    },
    /// A reply over the length limit: nothing is sent, and the user is told "Message too long".
    RejectedReply {
        route: Route,
    },
    MarkRead {
        route: Route,
        message_id_hex: String,
    },
}
redact!(Operation);

impl Operation {
    pub fn route(&self) -> &Route {
        match self {
            Self::Reply { route, .. }
            | Self::RejectedReply { route }
            | Self::MarkRead { route, .. } => route,
        }
    }
}

/// None when the response carries no work: an empty reply, or Mark as read without a message.
pub fn operation(kind: ActionKind, text: Option<&str>, route: Route) -> Option<Operation> {
    match kind {
        ActionKind::Reply => {
            let text = outgoing_reply_text(text)?;
            if admits_text(&text) {
                Some(Operation::Reply { route, text })
            } else {
                Some(Operation::RejectedReply { route })
            }
        }
        ActionKind::MarkRead => {
            let message_id_hex = route.message_id_hex.clone().filter(|id| !id.is_empty())?;
            Some(Operation::MarkRead {
                route,
                message_id_hex,
            })
        }
    }
}

/// The composer's rules: trimmed and not empty. The length is checked apart, so a long text is never shortened.
pub fn outgoing_reply_text(text: Option<&str>) -> Option<String> {
    let trimmed = text?.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

pub fn admits_text(text: &str) -> bool {
    // No character is shorter than one byte.
    text.len() <= MAX_MESSAGE_LENGTH || text.graphemes(true).count() <= MAX_MESSAGE_LENGTH
}

/// How long the action may take, or None when the system's time left cannot hold the work and the closing of the storage.
/// `background_time_remaining` is the system's answer, in seconds; none counts as unbounded.
pub fn effective_deadline(
    requested: Duration,
    background_time_remaining: Option<f64>,
    context: ActionContext,
) -> Option<Duration> {
    let requested_seconds = requested.as_secs_f64();
    if requested_seconds <= 0.0 {
        return None;
    }
    let remaining = background_time_remaining.unwrap_or(f64::INFINITY);
    match context {
        ActionContext::Foreground => Some(requested),
        ActionContext::Background => bounded(requested, remaining),
        ActionContext::ColdBackgroundLaunch => bounded(
            requested.min(Duration::from_secs_f64(COLD_LAUNCH_MAXIMUM_WORK_SECONDS)),
            remaining,
        ),
    }
}

fn bounded(requested: Duration, remaining: f64) -> Option<Duration> {
    if remaining.is_nan() {
        return None;
    }
    if remaining.is_infinite() || remaining >= f64::MAX / 2.0 {
        return (remaining > 0.0).then_some(requested);
    }
    if remaining >= requested.as_secs_f64() + STORAGE_CLOSE_RESERVE_SECONDS {
        return Some(requested);
    }
    let for_work = remaining - STORAGE_CLOSE_RESERVE_SECONDS;
    (for_work >= MINIMUM_WORK_SECONDS).then(|| Duration::from_secs_f64(for_work))
}

/// What the user is told when an action did not happen.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ActionFailure {
    /// "Reply not sent", "Open the chat to try again."
    ReplyNotSent,
    /// "Couldn't mark as read", "Open the chat to try again."
    MarkReadFailed,
    /// "Message too long", "Shorten your message, then send again."
    ReplyTooLong,
}

impl ActionFailure {
    const OPEN_CHAT_TO_TRY_AGAIN: &str = "Open the chat to try again.";

    /// The failure when an operation does not happen.
    pub fn of(operation: &Operation) -> Self {
        match operation {
            Operation::Reply { .. } => Self::ReplyNotSent,
            Operation::RejectedReply { .. } => Self::ReplyTooLong,
            Operation::MarkRead { .. } => Self::MarkReadFailed,
        }
    }

    pub fn english(self) -> (&'static str, &'static str) {
        match self {
            Self::ReplyNotSent => ("Reply not sent", Self::OPEN_CHAT_TO_TRY_AGAIN),
            Self::MarkReadFailed => ("Couldn't mark as read", Self::OPEN_CHAT_TO_TRY_AGAIN),
            Self::ReplyTooLong => ("Message too long", "Shorten your message, then send again."),
        }
    }

    /// The notice while the app is not in front: a toast would not be seen. A tap opens the chat. It replaces an earlier
    /// notice of the same notification, and no read takes it away.
    pub fn notification(self, route: &Route, now_ms: u64) -> LocalNotification {
        let (title, body) = self.english();
        let (public_title, public_body) = generic_content_text();
        // White Noise Android tells it in a toast, outside any channel; a notification needs one.
        let channel = NotificationChannel::Direct;
        LocalNotification {
            id: format!("action-failure:{}", route.notification_key),
            thread_id: format!("{}:{}", route.account_ref, route.group_id_hex),
            title: title.to_owned(),
            body: body.to_owned(),
            delay_ms: 0,
            timestamp_ms: now_ms,
            route: route.clone(),
            account_id_hex: String::new(),
            is_mention: false,
            is_message: false,
            is_action_failure: true,
            is_group_conversation: false,
            public_title: public_title.english(),
            public_body: public_body.english(),
            channel_id: channel.id().to_owned(),
            channel_name: channel.name().to_owned(),
        }
    }
}

/// What an action needs of MDK, behind a trait so the rules can be tested without a runtime.
pub trait ActionRuntime {
    /// Sends the text and waits until it is published. Err when it was not.
    fn send_text(
        &self,
        account_ref: &str,
        group_id_hex: &str,
        text: String,
    ) -> impl Future<Output = Result<(), ()>> + Send;
    /// The read marker only moves in a chat whose read state was set up: the conversation does it when it opens.
    fn initialize_read_state(
        &self,
        account_ref: &str,
        group_id_hex: &str,
    ) -> impl Future<Output = ()> + Send;
    /// Marks the message and all before it read. Ok with whether the chat still has unread messages, when MDK says.
    fn mark_read(
        &self,
        account_ref: &str,
        group_id_hex: &str,
        message_id_hex: &str,
    ) -> impl Future<Output = Result<Option<bool>, ()>> + Send;
}

/// A read MDK confirmed, for the notifications it takes away.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReadDone {
    pub message_id_hex: String,
    pub still_has_unread: Option<bool>,
}

/// How an operation ended.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Performed {
    /// The reply was sent, or the read marked: no failure is told, also when what follows did not finish.
    pub succeeded: bool,
    pub read: Option<ReadDone>,
}

/// Carries out one operation. `succeeded` is set as soon as the change is made, before what follows it, so that a deadline
/// that ends the work then does not report a sent reply as not sent.
pub async fn perform(
    operation: &Operation,
    runtime: &impl ActionRuntime,
    succeeded: &AtomicBool,
) -> Performed {
    let mut performed = Performed::default();
    match operation {
        Operation::RejectedReply { .. } => {}
        Operation::Reply { route, text } => {
            if runtime
                .send_text(&route.account_ref, &route.group_id_hex, text.clone())
                .await
                .is_err()
            {
                return performed;
            }
            succeeded.store(true, Ordering::SeqCst);
            performed.succeeded = true;
            // Replying means the message was read. A read that fails then is no failure of the reply.
            if let Some(message) = route.message_id_hex.as_deref().filter(|id| !id.is_empty()) {
                performed.read = read(runtime, route, message).await;
            }
        }
        Operation::MarkRead {
            route,
            message_id_hex,
        } => {
            performed.read = read(runtime, route, message_id_hex).await;
            performed.succeeded = performed.read.is_some();
            succeeded.store(performed.succeeded, Ordering::SeqCst);
        }
    }
    performed
}

async fn read(
    runtime: &impl ActionRuntime,
    route: &Route,
    message_id_hex: &str,
) -> Option<ReadDone> {
    runtime
        .initialize_read_state(&route.account_ref, &route.group_id_hex)
        .await;
    let still_has_unread = runtime
        .mark_read(&route.account_ref, &route.group_id_hex, message_id_hex)
        .await
        .ok()?;
    Some(ReadDone {
        message_id_hex: message_id_hex.to_owned(),
        still_has_unread,
    })
}

/// Runs `work` within `deadline`. Answers whether the change was made: also when the deadline ended what followed it.
pub async fn within_deadline<F: Future<Output = Performed>>(
    deadline: Duration,
    succeeded: Arc<AtomicBool>,
    work: F,
) -> Performed {
    match tokio::time::timeout(deadline, work).await {
        Ok(performed) => performed,
        Err(_) => Performed {
            succeeded: succeeded.load(Ordering::SeqCst),
            read: None,
        },
    }
}

/// Where a failure is told.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FailureSurface {
    /// The app is in front: a toast, as White Noise's `appState.present(.error(…))`.
    Toast,
    /// Else a notification whose tap opens the chat: a toast would not be seen. A toast when the phone does not take it.
    Notification,
}

/// What follows an action, decided without the phone.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Finish {
    /// The read MDK confirmed: its notifications go, as after any read.
    pub read: Option<ReadDone>,
    /// The badge a frozen runtime counted.
    pub badge: Option<u32>,
    /// The delivered notification of the exact message acted on.
    pub remove_delivered: Option<String>,
    pub failure: Option<(ActionFailure, FailureSurface)>,
}

/// What follows `operation`, which did what `performed` says, with `badge` counted after it.
pub fn finish(
    operation: &Operation,
    performed: Performed,
    badge: Option<u64>,
    app_active: bool,
) -> Finish {
    let route = operation.route();
    let failure = (!performed.succeeded).then(|| {
        let surface = if app_active {
            FailureSurface::Toast
        } else {
            FailureSurface::Notification
        };
        (ActionFailure::of(operation), surface)
    });
    Finish {
        read: performed.read,
        badge: badge.map(|count| u32::try_from(count).unwrap_or(u32::MAX)),
        remove_delivered: performed
            .succeeded
            .then(|| exact_delivered_to_remove(route))
            .flatten(),
        failure,
    }
}

/// The delivered notification of the exact message acted on, for notifications older than the read cleanup. A chat's
/// batch is left to the read, which knows whether newer messages are in it.
pub fn exact_delivered_to_remove(route: &Route) -> Option<String> {
    (!route.notification_key.starts_with(BATCH_PREFIX) && !route.notification_key.is_empty())
        .then(|| route.notification_key.clone())
}

#[cfg(test)]
#[path = "actions_tests.rs"]
mod tests;
