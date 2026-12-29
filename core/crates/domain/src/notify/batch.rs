// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/ForegroundNotificationBatch.swift
//! While the app runs, messages of one chat within two seconds become one notification that counts them.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use specta::Type;

use super::{
    mode::NotificationPreviewMode,
    projection::{NotificationPresentation, NotificationRoute},
    text::NotificationText,
};

/// How long one chat's window collects, in milliseconds.
pub const INTERVAL_MS: i64 = 2_000;
/// How many chats are collected at once; more are shown as they come.
pub const MAXIMUM_CONVERSATIONS: usize = 32;
/// How many notification ids one window remembers to tell repeats from new ones.
const MAXIMUM_KEYS: usize = 512;
/// The shortest delay, so a notification is never shown before the one it replaces.
const MINIMUM_DELAY_MS: i64 = 10;

/// A notification to show, in `delay_ms`, under its chat's id: a later one for the chat replaces it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NotificationPlan {
    pub presentation: NotificationPresentation,
    #[specta(type = u32)]
    pub delay_ms: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct Key {
    account: String,
    group: String,
}

struct Window {
    deadline: i64,
    keys: HashSet<String>,
    count: u64,
    contains_mention: bool,
    latest: Option<NotificationPresentation>,
}

/// The windows of the chats that had a message in the last two seconds.
#[derive(Default)]
pub struct ForegroundNotificationBatch {
    windows: HashMap<Key, Window>,
}

impl ForegroundNotificationBatch {
    /// The one id a chat's notifications share while the app runs.
    pub fn identifier(account: &str, group: &str) -> String {
        format!("foreground-chat:{}:{account}:{group}", account.len())
    }

    /// What to show for `incoming` at `now_ms`. The second and later message of a window show "{count} new messages",
    /// unless the preview mode is generic; the newest message's title and route stay.
    pub fn schedule(
        &mut self,
        incoming: NotificationPresentation,
        now_ms: i64,
        preview_mode: NotificationPreviewMode,
    ) -> NotificationPlan {
        self.windows.retain(|_, window| window.deadline > now_ms);
        let key = Key {
            account: incoming.route.account_ref.clone(),
            group: incoming.route.group_id_hex.clone(),
        };
        let identifier = Self::identifier(&key.account, &key.group);
        let existing = self.windows.contains_key(&key);
        let can_retain = existing || self.windows.len() < MAXIMUM_CONVERSATIONS;
        let mut window = self.windows.remove(&key).unwrap_or(Window {
            deadline: now_ms + INTERVAL_MS,
            keys: HashSet::new(),
            count: 0,
            contains_mention: false,
            latest: None,
        });
        if !window.keys.contains(&incoming.route.notification_key) {
            window.count = window.count.saturating_add(1);
            if window.keys.len() < MAXIMUM_KEYS {
                window.keys.insert(incoming.route.notification_key.clone());
            }
        }
        window.contains_mention |= incoming.is_mention;
        let base = match window.latest.take() {
            Some(latest) if latest.timestamp.0 > incoming.timestamp.0 => latest,
            _ => incoming,
        };
        window.latest = Some(base.clone());
        let deadline = window.deadline;
        let count = window.count;
        let contains_mention = window.contains_mention;
        if can_retain {
            self.windows.insert(key.clone(), window);
        }

        let summary = count > 1;
        let route = NotificationRoute {
            account_ref: key.account,
            group_id_hex: key.group,
            notification_key: identifier.clone(),
            message_id_hex: base.route.message_id_hex.clone(),
        };
        let body = if summary && preview_mode != NotificationPreviewMode::Generic {
            NotificationText::NewMessages {
                count: u32::try_from(count).unwrap_or(u32::MAX),
            }
        } else {
            base.body.clone()
        };
        let presentation = NotificationPresentation {
            identifier,
            thread_identifier: base.thread_identifier.clone(),
            title: base.title.clone(),
            body,
            route,
            timestamp: base.timestamp,
            is_mention: contains_mention,
            account_id_hex: base.account_id_hex.clone(),
            category: base.category,
            sender_name: (!summary).then(|| base.sender_name.clone()).flatten(),
            sender_account_id_hex: (!summary)
                .then(|| base.sender_account_id_hex.clone())
                .flatten(),
            sender_picture_url: (!summary)
                .then(|| base.sender_picture_url.clone())
                .flatten(),
            is_group_conversation: !summary && base.is_group_conversation,
        };
        NotificationPlan {
            presentation,
            delay_ms: if can_retain {
                (deadline - now_ms).max(MINIMUM_DELAY_MS)
            } else {
                0
            },
        }
    }

    /// Ends the windows of an account, a chat, or (with `read_messages`) those whose newest message was read. Answers
    /// the ids of the notifications to take away.
    pub fn cancel(
        &mut self,
        account: Option<&str>,
        group: Option<&str>,
        read_messages: Option<&HashSet<String>>,
    ) -> Vec<String> {
        let ended: Vec<Key> = self
            .windows
            .iter()
            .filter(|(key, window)| {
                account.is_none_or(|account| key.account == account)
                    && group.is_none_or(|group| key.group == group)
                    && read_messages.is_none_or(|read| {
                        window
                            .latest
                            .as_ref()
                            .and_then(|latest| latest.route.message_id_hex.as_ref())
                            .is_some_and(|message| read.contains(message))
                    })
            })
            .map(|(key, _)| key.clone())
            .collect();
        ended
            .into_iter()
            .map(|key| {
                self.windows.remove(&key);
                Self::identifier(&key.account, &key.group)
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notify::{
        fixtures::{no_nickname, update},
        projection::make_presentation,
        text::NotificationName,
    };

    use NotificationPreviewMode::{Generic, SenderAndMessage};

    fn shown(group: &str, message: &str, at: i64) -> NotificationPresentation {
        make_presentation(&update(group, message, at), &no_nickname, SenderAndMessage).unwrap()
    }

    #[test]
    fn the_first_message_of_a_chat_is_shown_as_it_is_after_the_window() {
        let mut batch = ForegroundNotificationBatch::default();
        let plan = batch.schedule(shown("g1", "m1", 100), 1_000, SenderAndMessage);
        assert_eq!(plan.delay_ms, INTERVAL_MS);
        assert_eq!(plan.presentation.identifier, "foreground-chat:2:me:g1");
        assert_eq!(
            plan.presentation.route.notification_key,
            plan.presentation.identifier
        );
        assert_eq!(
            plan.presentation.route.message_id_hex.as_deref(),
            Some("m1")
        );
        assert!(matches!(
            plan.presentation.body,
            NotificationText::SenderSaid { .. }
        ));
        assert_eq!(
            plan.presentation.sender_name,
            Some(NotificationName::Name("Alice".into()))
        );
    }

    #[test]
    fn more_messages_in_the_window_are_counted_and_keep_the_newest_and_the_deadline() {
        let mut batch = ForegroundNotificationBatch::default();
        batch.schedule(shown("g1", "m1", 100), 1_000, SenderAndMessage);
        let plan = batch.schedule(shown("g1", "m2", 300), 1_500, SenderAndMessage);
        assert_eq!(plan.delay_ms, 1_500);
        assert_eq!(
            plan.presentation.body,
            NotificationText::NewMessages { count: 2 }
        );
        assert_eq!(
            plan.presentation.route.message_id_hex.as_deref(),
            Some("m2")
        );
        assert_eq!(plan.presentation.sender_name, None);
        assert!(!plan.presentation.is_group_conversation);
        // An older message arriving late does not replace the newest.
        let late = batch.schedule(shown("g1", "m0", 50), 1_600, SenderAndMessage);
        assert_eq!(
            late.presentation.route.message_id_hex.as_deref(),
            Some("m2")
        );
        assert_eq!(
            late.presentation.body,
            NotificationText::NewMessages { count: 3 }
        );
        // The same notification again is not counted twice.
        let again = batch.schedule(shown("g1", "m2", 300), 1_700, SenderAndMessage);
        assert_eq!(
            again.presentation.body,
            NotificationText::NewMessages { count: 3 }
        );
    }

    #[test]
    fn a_window_ends_after_two_seconds_and_other_chats_have_their_own() {
        let mut batch = ForegroundNotificationBatch::default();
        batch.schedule(shown("g1", "m1", 1), 1_000, SenderAndMessage);
        let other = batch.schedule(shown("g2", "m2", 2), 1_100, SenderAndMessage);
        assert!(matches!(
            other.presentation.body,
            NotificationText::SenderSaid { .. }
        ));
        let after = batch.schedule(shown("g1", "m3", 3), 3_000, SenderAndMessage);
        assert!(matches!(
            after.presentation.body,
            NotificationText::SenderSaid { .. }
        ));
        assert_eq!(after.delay_ms, INTERVAL_MS);
    }

    #[test]
    fn generic_mode_keeps_the_generic_words_and_a_mention_marks_the_whole_window() {
        let mut batch = ForegroundNotificationBatch::default();
        let generic = |group, message, at| {
            let mut update = update(group, message, at);
            update.is_mention = message == "m1";
            make_presentation(&update, &no_nickname, Generic).unwrap()
        };
        batch.schedule(generic("g1", "m1", 1), 0, Generic);
        let plan = batch.schedule(generic("g1", "m2", 2), 10, Generic);
        assert_eq!(
            plan.presentation.body,
            NotificationText::NewEncryptedMessage
        );
        assert!(plan.presentation.is_mention);
    }

    #[test]
    fn past_thirty_two_chats_a_message_is_shown_at_once_and_not_kept() {
        let mut batch = ForegroundNotificationBatch::default();
        for chat in 0..MAXIMUM_CONVERSATIONS {
            batch.schedule(shown(&format!("g{chat}"), "m", 1), 0, SenderAndMessage);
        }
        let flood = batch.schedule(shown("extra", "m1", 1), 0, SenderAndMessage);
        assert_eq!(flood.delay_ms, 0);
        let again = batch.schedule(shown("extra", "m2", 2), 0, SenderAndMessage);
        assert!(matches!(
            again.presentation.body,
            NotificationText::SenderSaid { .. }
        ));
    }

    #[test]
    fn reading_a_chat_takes_its_notification_away() {
        let mut batch = ForegroundNotificationBatch::default();
        batch.schedule(shown("g1", "m1", 1), 0, SenderAndMessage);
        batch.schedule(shown("g2", "m2", 1), 0, SenderAndMessage);
        let unread: HashSet<String> = ["other".to_owned()].into();
        assert!(batch.cancel(None, None, Some(&unread)).is_empty());
        let read: HashSet<String> = ["m1".to_owned()].into();
        assert_eq!(
            batch.cancel(None, None, Some(&read)),
            ["foreground-chat:2:me:g1"]
        );
        assert_eq!(
            batch.cancel(Some("me"), Some("g2"), None),
            ["foreground-chat:2:me:g2"]
        );
        assert!(batch.cancel(Some("me"), None, None).is_empty());
    }
}
