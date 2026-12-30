// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (present, the batches,
// reconcileDeliveredNotificationsAfterRead, DeliveredNotificationReadCleanupPolicy, cancelForegroundBatches, the bounded
// routes), Core/NotificationCoordinator.swift (the foreground gate: the account's switch, archived chats read once per
// two seconds, the chat's mode at the decision point) and whitenoise-android's notifications/NotificationChannelSpec.kt
// (the channels).
//! What the phone is told while the app runs, decided without the phone: which update becomes which notification, which
//! notifications a read takes away, and where a tap goes. `mod.rs` carries it out.

use std::collections::{HashMap, HashSet};

use marmot_app::{NotificationTrigger, NotificationUpdate};

use crate::calls::missed::MissedCall;
use crate::{
    notify::wake::WakeReads,
    notify::{
        ForegroundNotificationBatch, NotificationFocus, NotificationPresentation,
        NotificationRoute,
        calls::{CallGate, missed_call_notification},
        policy::{Gate, should_present},
        preferences::{MdkMute, PreferencesSnapshot, effective_mode},
        projection::{NotificationCategory, generic_content_text, make_presentation},
        radio::{RadioNotified, Receiver, mark_by_radio},
    },
    ports::notifier::{Delivered, LocalNotification, Route},
};

/// How long the archived chats of an account are trusted: a catch-up brings many updates at once, and each read is of
/// all chats. Archiving a chat counts from its next message.
pub const ARCHIVED_LIFETIME_MS: i64 = 2_000;
/// Taps that wait for the page: the newest 32.
pub const MAX_PENDING_ROUTES: usize = 32;

/// Android's channels: what the user can turn off or change in the system's settings. Their ids are kept for good.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NotificationChannel {
    Direct,
    Group,
    Mentions,
    Reactions,
    Invites,
    Membership,
    /// Missed calls (design audit P3). Never an MDK update.
    Calls,
}

impl NotificationChannel {
    /// Reactions, then mentions, then direct and group messages, as White Noise Android routes them.
    pub fn of(update: &NotificationUpdate) -> Self {
        match update.trigger {
            NotificationTrigger::GroupInvite => Self::Invites,
            NotificationTrigger::RemovedFromGroup
            | NotificationTrigger::MadeAdmin
            | NotificationTrigger::RemovedAsAdmin => Self::Membership,
            NotificationTrigger::NewMessage if update.reaction_emoji.is_some() => Self::Reactions,
            NotificationTrigger::NewMessage if update.is_mention => Self::Mentions,
            NotificationTrigger::NewMessage if update.is_dm => Self::Direct,
            NotificationTrigger::NewMessage => Self::Group,
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::Direct => "messages_dm",
            Self::Group => "messages_group",
            Self::Mentions => "mentions",
            Self::Reactions => "reactions_v2",
            Self::Invites => "invites_v2",
            Self::Membership => "group_membership_v1",
            Self::Calls => "missed_calls_v1",
        }
    }

    /// The name in the system's settings. English, as the rest of what the phone is told: see docs/notifications.md.
    pub fn name(self) -> &'static str {
        match self {
            Self::Direct => "Direct messages",
            Self::Group => "Group messages",
            Self::Mentions => "Mentions",
            Self::Reactions => "Reactions",
            Self::Invites => "Invites",
            Self::Membership => "Group membership",
            Self::Calls => "Missed calls",
        }
    }
}

/// The state of the notifications while the app runs.
#[derive(Default)]
pub struct Presenter {
    batch: ForegroundNotificationBatch,
    focus: NotificationFocus,
    /// The archived chats of an account, and when they were read.
    archived: HashMap<String, (i64, HashSet<String>)>,
    routes: Vec<NotificationRoute>,
    /// The radio texts told, so that their relay copies are not (#1047).
    by_radio: RadioNotified,
}

impl Presenter {
    /// The notification to show for `update`, or None when it is not shown. Reads what it needs from `reads` only for
    /// an update that could be shown. The relay copy of a radio text told already is not shown again.
    pub fn present(
        &mut self,
        update: &NotificationUpdate,
        preferences: &PreferencesSnapshot,
        reads: &dyn WakeReads,
        now_ms: i64,
    ) -> Option<LocalNotification> {
        if self.by_radio.is_relay_copy(update) {
            return None;
        }
        self.decide(update, preferences, reads, now_ms, false)
    }

    /// The notification for a text that came over the radio ([`radio_update`](crate::notify::radio::radio_update)), as
    /// for MDK's, with "· by radio" after its title. Told once: neither the same packet again nor its relay copy is.
    pub fn present_by_radio(
        &mut self,
        update: &NotificationUpdate,
        preferences: &PreferencesSnapshot,
        reads: &dyn WakeReads,
        now_ms: i64,
    ) -> Option<LocalNotification> {
        let message = update.message_id_hex.as_deref()?;
        if !self.by_radio.remember(&update.account_ref, message) {
            return None;
        }
        self.decide(update, preferences, reads, now_ms, true)
    }

    fn decide(
        &mut self,
        update: &NotificationUpdate,
        preferences: &PreferencesSnapshot,
        reads: &dyn WakeReads,
        now_ms: i64,
        by_radio: bool,
    ) -> Option<LocalNotification> {
        if update.is_from_self {
            return None;
        }
        // A switch that cannot be read is on, and a chat list that cannot be read archives nothing: both are about
        // attention. A mute that cannot be read is a mute, as everywhere.
        let gate = Gate {
            local_notifications_enabled: reads
                .local_notifications_enabled(&update.account_ref)
                .unwrap_or(true),
            is_archived: self.is_archived(reads, &update.account_ref, &update.group_id_hex, now_ms),
            notify_mode: effective_mode(
                preferences,
                &update.account_id_hex,
                &update.group_id_hex,
                reads
                    .chat_mute(&update.account_ref, &update.group_id_hex)
                    .unwrap_or(MdkMute {
                        muted: true,
                        muted_until_ms: None,
                    }),
                now_ms,
            ),
            is_mention: update.is_mention,
            mentions_break_through_mute: preferences.mentions_break_through_mute(),
        };
        if !should_present(gate, &self.focus, &update.account_ref, &update.group_id_hex) {
            return None;
        }
        let preview_mode = preferences.preview_mode();
        // Nicknames live in the web view's storage, which the back end cannot read.
        let mut presentation = make_presentation(update, &|_, _| None, preview_mode)?;
        if by_radio {
            presentation = mark_by_radio(presentation, preview_mode);
        }
        let mut delay_ms = 0;
        if update.trigger == NotificationTrigger::NewMessage {
            let plan = self.batch.schedule(presentation, now_ms, preview_mode);
            presentation = plan.presentation;
            delay_ms = u32::try_from(plan.delay_ms).unwrap_or(u32::MAX);
        }
        Some(native(
            presentation,
            NotificationChannel::of(update),
            delay_ms,
        ))
    }

    /// The notification of a missed call (`notify::calls`): behind the account's "Notify me about calls", an archived
    /// chat, the chat's mode and the chat on screen, as a message is, and worded as the preview mode allows. At once.
    pub fn present_missed_call(
        &mut self,
        receiver: &Receiver,
        missed: &MissedCall,
        sender_name: Option<&str>,
        preferences: &PreferencesSnapshot,
        reads: &dyn WakeReads,
        now_ms: i64,
    ) -> Option<LocalNotification> {
        let gate = CallGate {
            calls_on: preferences.call_notifications(&receiver.account_id_hex),
            archived: self.is_archived(reads, &receiver.account_ref, &missed.group_id_hex, now_ms),
            notify_mode: effective_mode(
                preferences,
                &receiver.account_id_hex,
                &missed.group_id_hex,
                reads
                    .chat_mute(&receiver.account_ref, &missed.group_id_hex)
                    .unwrap_or(MdkMute {
                        muted: true,
                        muted_until_ms: None,
                    }),
                now_ms,
            ),
        };
        let presentation = missed_call_notification(
            receiver,
            missed,
            sender_name,
            gate,
            &self.focus,
            preferences.preview_mode(),
        )?;
        Some(native(presentation, NotificationChannel::Calls, 0))
    }

    fn is_archived(
        &mut self,
        reads: &dyn WakeReads,
        account_ref: &str,
        group_id_hex: &str,
        now_ms: i64,
    ) -> bool {
        self.archived
            .retain(|_, (read_at, _)| now_ms - *read_at < ARCHIVED_LIFETIME_MS);
        if let Some((_, keys)) = self.archived.get(account_ref) {
            return keys.contains(group_id_hex);
        }
        let Some(chats) = reads.chats(account_ref) else {
            return false;
        };
        let keys: HashSet<String> = chats
            .into_iter()
            .filter_map(|(group, archived)| archived.then_some(group))
            .collect();
        let archived = keys.contains(group_id_hex);
        self.archived.insert(account_ref.to_owned(), (now_ms, keys));
        archived
    }

    /// The chat on screen. A notification of it that still waits is taken away: it would be shown while the chat is
    /// open. Answers the ids of those.
    pub fn set_focus(&mut self, focus: NotificationFocus) -> Vec<String> {
        let ended = match (&focus.account_ref, &focus.group_id_hex) {
            (Some(account), Some(group)) if focus.app_active => {
                self.batch.cancel(Some(account), Some(group), None)
            }
            _ => Vec::new(),
        };
        self.focus = focus;
        ended
    }

    #[cfg(any(test, feature = "test-support"))]
    pub fn focus(&self) -> &NotificationFocus {
        &self.focus
    }

    /// Whether the page says the app is in front, where a toast is seen.
    pub fn app_active(&self) -> bool {
        self.focus.app_active
    }

    /// After a read MDK confirmed: the waiting notifications of the chat to take away. All of them when nothing is unread
    /// any more; else those whose newest message was read.
    pub fn pending_after_read(
        &mut self,
        account_ref: &str,
        group_id_hex: &str,
        read_message_ids: &HashSet<String>,
        still_has_unread: Option<bool>,
    ) -> Vec<String> {
        if read_message_ids.is_empty() {
            return Vec::new();
        }
        let read = (still_has_unread != Some(false)).then_some(read_message_ids);
        self.batch
            .cancel(Some(account_ref), Some(group_id_hex), read)
    }

    /// An account signs out or is removed: its waiting notifications are taken away. Those shown stay.
    pub fn account_left(&mut self, account_ref: &str) -> Vec<String> {
        self.batch.cancel(Some(account_ref), None, None)
    }

    /// The preview mode changed: every waiting notification was worded in the mode left behind, so all are taken away,
    /// as White Noise's settings call `cancelForegroundBatches`. Those shown stay.
    pub fn preview_changed(&mut self) -> Vec<String> {
        self.batch.cancel(None, None, None)
    }

    /// A tap the page has not taken yet.
    pub fn tapped(&mut self, route: NotificationRoute) {
        self.routes.push(route);
        if self.routes.len() > MAX_PENDING_ROUTES {
            let extra = self.routes.len() - MAX_PENDING_ROUTES;
            self.routes.drain(..extra);
        }
    }

    /// The taps that wait, oldest first. The page opens each, so the newest is what stays open.
    pub fn take_routes(&mut self) -> Vec<NotificationRoute> {
        std::mem::take(&mut self.routes)
    }
}

/// The delivered notifications a read takes away: a message's notifications of the chat, all of them when nothing is
/// unread any more, else those of the messages read. Never the notice that an action failed.
pub fn delivered_after_read(
    delivered: &[Delivered],
    account_ref: &str,
    group_id_hex: &str,
    read_message_ids: &HashSet<String>,
    remove_entire_conversation: bool,
) -> Vec<String> {
    if read_message_ids.is_empty() {
        return Vec::new();
    }
    delivered
        .iter()
        .filter(|shown| shown.is_message && !shown.is_action_failure)
        .filter_map(|shown| {
            let route = shown.route.as_ref()?;
            if route.account_ref != account_ref || route.group_id_hex != group_id_hex {
                return None;
            }
            let read = remove_entire_conversation
                || route
                    .message_id_hex
                    .as_ref()
                    .is_some_and(|message| read_message_ids.contains(message));
            read.then(|| shown.id.clone())
        })
        .collect()
}

/// What the phone is given: the words in English, and the generic words for Android's lock screen.
pub fn native(
    presentation: NotificationPresentation,
    channel: NotificationChannel,
    delay_ms: u32,
) -> LocalNotification {
    let (public_title, public_body) = generic_content_text();
    LocalNotification {
        id: presentation.identifier,
        thread_id: presentation.thread_identifier,
        title: presentation.title.english(),
        body: presentation.body.english(),
        delay_ms,
        timestamp_ms: u64::try_from(presentation.timestamp.0).unwrap_or(0),
        route: Route {
            account_ref: presentation.route.account_ref,
            group_id_hex: presentation.route.group_id_hex,
            notification_key: presentation.route.notification_key,
            message_id_hex: presentation.route.message_id_hex,
        },
        account_id_hex: presentation.account_id_hex,
        is_mention: presentation.is_mention,
        is_message: presentation.category == Some(NotificationCategory::Message),
        is_action_failure: false,
        is_group_conversation: presentation.is_group_conversation,
        public_title: public_title.english(),
        public_body: public_body.english(),
        channel_id: channel.id().to_owned(),
        channel_name: channel.name().to_owned(),
    }
}

/// A tap's route, as the page gets it. An empty message id is none.
pub fn route_of(route: Route) -> NotificationRoute {
    NotificationRoute {
        account_ref: route.account_ref,
        group_id_hex: route.group_id_hex,
        notification_key: route.notification_key,
        message_id_hex: route.message_id_hex.filter(|id| !id.is_empty()),
    }
}

#[cfg(test)]
#[path = "presenter_tests.rs"]
mod tests;
