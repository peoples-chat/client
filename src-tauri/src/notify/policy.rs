// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/NotificationPresentationPolicy.swift and
// NotificationServiceProjection.swift (NotificationServiceRenderDecision).
//! Which notifications are shown: the per-chat mode, archived chats, the account's switch, the chat on screen, and how
//! many one wake may add.

use std::collections::{BTreeSet, HashMap};

use marmot_app::{
    BackgroundNotificationCollection, NotificationCollectionStatus, NotificationUpdate,
};
use serde::{Deserialize, Serialize};
use specta::Type;

use super::{
    mode::{ChatNotifyMode, NotificationPreviewMode},
    projection::{NotificationPresentation, NotificationRoute, make_presentation},
    text::NotificationText,
};

/// How many notifications a wake adds one by one besides the one that woke it.
pub const MAX_ADDITIONAL_PRESENTATIONS: usize = 8;
/// How many summaries of different chats a wake adds at most; the rest fold into one.
pub const MAX_OVERFLOW_SUMMARIES: usize = MAX_ADDITIONAL_PRESENTATIONS;

/// The chat the user has open, if the app is in front.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NotificationFocus {
    pub app_active: bool,
    pub account_ref: Option<String>,
    pub group_id_hex: Option<String>,
}

/// What decides about one notification, besides the chat on screen.
#[derive(Clone, Copy, Debug)]
pub struct Gate {
    pub local_notifications_enabled: bool,
    pub is_archived: bool,
    pub notify_mode: ChatNotifyMode,
    pub is_mention: bool,
    pub mentions_break_through_mute: bool,
}

/// Whether one notification is shown while the app runs. Not for the chat the user is looking at.
pub fn should_present(
    gate: Gate,
    focus: &NotificationFocus,
    update_account_ref: &str,
    update_group_id_hex: &str,
) -> bool {
    if !gate.local_notifications_enabled || gate.is_archived {
        return false;
    }
    if !notify_mode_allows(
        gate.notify_mode,
        gate.is_mention,
        gate.mentions_break_through_mute,
    ) {
        return false;
    }
    if !focus.app_active {
        return true;
    }
    match (&focus.account_ref, &focus.group_id_hex) {
        (Some(account), Some(group)) => {
            account != update_account_ref || group != update_group_id_hex
        }
        _ => true,
    }
}

/// The per-chat gate every path shares. A muted chat (`Nothing`) lets only a mention through, and only when the device
/// lets mentions break through a mute.
pub fn notify_mode_allows(
    mode: ChatNotifyMode,
    is_mention: bool,
    mentions_break_through_mute: bool,
) -> bool {
    match mode {
        ChatNotifyMode::All => true,
        ChatNotifyMode::MentionsOnly => is_mention,
        ChatNotifyMode::Nothing => is_mention && mentions_break_through_mute,
    }
}

/// What a wake shows.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ServiceDecision {
    /// The alert that woke the app becomes `primary`; the others are added.
    Decorate {
        primary: Box<NotificationPresentation>,
        additional: Vec<NotificationPresentation>,
    },
    /// Everything in the wake was held back (muted, archived, switched off, the account's own). The alert cannot be
    /// dropped, so it is delivered with the generic text and without sound.
    DeliverQuietly,
    /// Nothing to show: the generic text.
    Fallback,
}

/// What the decision reads besides the wake. The defaults let everything through, as White Noise's do.
pub struct ServiceInputs<'a> {
    /// Per account reference.
    pub local_notifications_enabled: &'a dyn Fn(&str) -> bool,
    /// Per account reference and chat.
    pub is_archived: &'a dyn Fn(&str, &str) -> bool,
    /// Per account id (hex) and chat: the mute store's key.
    pub notify_mode: &'a dyn Fn(&str, &str) -> ChatNotifyMode,
    pub mentions_break_through_mute: bool,
    pub nickname: &'a dyn Fn(&str, &str) -> Option<String>,
    pub preview_mode: NotificationPreviewMode,
}

impl Default for ServiceInputs<'_> {
    fn default() -> Self {
        Self {
            local_notifications_enabled: &|_| true,
            is_archived: &|_, _| false,
            notify_mode: &|_, _| ChatNotifyMode::All,
            mentions_break_through_mute: false,
            nickname: &|_, _| None,
            preview_mode: NotificationPreviewMode::SenderAndMessage,
        }
    }
}

pub fn service_decision(
    collection: &BackgroundNotificationCollection,
    inputs: &ServiceInputs<'_>,
) -> ServiceDecision {
    match collection.status {
        NotificationCollectionStatus::NewData => {
            let allowed: Vec<&NotificationUpdate> =
                ordered_presentable_updates(&collection.notifications, inputs)
                    .into_iter()
                    .filter(|update| {
                        notify_mode_allows(
                            (inputs.notify_mode)(&update.account_id_hex, &update.group_id_hex),
                            update.is_mention,
                            inputs.mentions_break_through_mute,
                        )
                    })
                    .collect();
            if allowed.is_empty() && !collection.notifications.is_empty() {
                return ServiceDecision::DeliverQuietly;
            }
            let Some(primary) = allowed
                .first()
                .and_then(|update| make_presentation(update, inputs.nickname, inputs.preview_mode))
            else {
                return ServiceDecision::Fallback;
            };
            ServiceDecision::Decorate {
                primary: Box::new(primary),
                additional: bounded_additional_presentations(&allowed[1..], inputs),
            }
        }
        NotificationCollectionStatus::NoData | NotificationCollectionStatus::Failed => {
            ServiceDecision::Fallback
        }
    }
}

/// The accounts whose notifications pass every cheap gate, and so need the costly read of their archived chats.
pub fn account_refs_requiring_archived_lookup(
    collection: &BackgroundNotificationCollection,
    inputs: &ServiceInputs<'_>,
) -> BTreeSet<String> {
    collection
        .notifications
        .iter()
        .filter(|update| {
            !update.is_from_self
                && (inputs.local_notifications_enabled)(&update.account_ref)
                && notify_mode_allows(
                    (inputs.notify_mode)(&update.account_id_hex, &update.group_id_hex),
                    update.is_mention,
                    inputs.mentions_break_through_mute,
                )
        })
        .map(|update| update.account_ref.clone())
        .collect()
}

/// Newest first; equal times in a fixed order. Switched-off accounts, archived chats and the account's own go.
pub fn ordered_presentable_updates<'u>(
    updates: &'u [NotificationUpdate],
    inputs: &ServiceInputs<'_>,
) -> Vec<&'u NotificationUpdate> {
    let mut kept: Vec<&NotificationUpdate> = updates
        .iter()
        .filter(|update| {
            !update.is_from_self
                && (inputs.local_notifications_enabled)(&update.account_ref)
                && !(inputs.is_archived)(&update.account_ref, &update.group_id_hex)
        })
        .collect();
    kept.sort_by(|a, b| {
        b.timestamp_ms
            .cmp(&a.timestamp_ms)
            .then_with(|| stable_sort_key(a).cmp(&stable_sort_key(b)))
    });
    kept
}

fn stable_sort_key(update: &NotificationUpdate) -> String {
    [
        update.account_ref.as_str(),
        update.group_id_hex.as_str(),
        update.conversation_key.as_str(),
        update.notification_key.as_str(),
        update.message_id_hex.as_deref().unwrap_or_default(),
        update.sender.account_id_hex.as_str(),
    ]
    .join("|")
}

/// Up to eight are added one by one. When more are left than that and one, the rest become summaries: MDK has already
/// moved past them, so they may not just be dropped.
pub fn bounded_additional_presentations(
    additional: &[&NotificationUpdate],
    inputs: &ServiceInputs<'_>,
) -> Vec<NotificationPresentation> {
    let present = |update: &&NotificationUpdate| {
        make_presentation(update, inputs.nickname, inputs.preview_mode)
    };
    if additional.len() <= MAX_ADDITIONAL_PRESENTATIONS + 1 {
        return additional.iter().filter_map(present).collect();
    }
    let (shown, overflow) = additional.split_at(MAX_ADDITIONAL_PRESENTATIONS);
    let mut presentations: Vec<_> = shown.iter().filter_map(present).collect();
    presentations.extend(overflow_summary_presentations(overflow, inputs));
    presentations
}

struct Bucket<'u> {
    first: &'u NotificationUpdate,
    count: usize,
    contains_mention: bool,
}

/// One summary per conversation, at most eight; the conversations after the seventh fold into one more, which opens
/// the first of them.
pub fn overflow_summary_presentations(
    overflow: &[&NotificationUpdate],
    inputs: &ServiceInputs<'_>,
) -> Vec<NotificationPresentation> {
    let mut buckets: HashMap<(String, String, String), Bucket<'_>> = HashMap::new();
    let mut order = Vec::new();
    for update in overflow {
        let thread = if update.conversation_key.is_empty() {
            format!("{}:{}", update.account_ref, update.group_id_hex)
        } else {
            update.conversation_key.clone()
        };
        let key = (
            update.account_ref.clone(),
            update.group_id_hex.clone(),
            thread,
        );
        match buckets.get_mut(&key) {
            Some(bucket) => {
                bucket.count += 1;
                bucket.contains_mention |= update.is_mention;
            }
            None => {
                buckets.insert(
                    key.clone(),
                    Bucket {
                        first: update,
                        count: 1,
                        contains_mention: update.is_mention,
                    },
                );
                order.push(key);
            }
        }
    }

    let mut aggregate = None;
    if order.len() > MAX_OVERFLOW_SUMMARIES {
        let tail = order.split_off(MAX_OVERFLOW_SUMMARIES - 1);
        let tail: Vec<&Bucket<'_>> = tail.iter().filter_map(|key| buckets.get(key)).collect();
        if let Some(first) = tail.first() {
            aggregate = Some(Bucket {
                first: first.first,
                count: tail.iter().map(|bucket| bucket.count).sum(),
                contains_mention: tail.iter().any(|bucket| bucket.contains_mention),
            });
        }
    }
    order
        .iter()
        .filter_map(|key| buckets.get(key))
        .chain(aggregate.as_ref())
        .filter_map(|bucket| {
            let base = make_presentation(bucket.first, inputs.nickname, inputs.preview_mode)?;
            Some(summary_presentation(
                &base,
                bucket.count,
                bucket.contains_mention,
            ))
        })
        .collect()
}

/// "{count} more messages", opening the chat. It mentions the account when any of its messages did: one that does not
/// say would read as a mention later.
pub fn summary_presentation(
    base: &NotificationPresentation,
    overflow_count: usize,
    contains_mention: bool,
) -> NotificationPresentation {
    let route = NotificationRoute {
        account_ref: base.route.account_ref.clone(),
        group_id_hex: base.route.group_id_hex.clone(),
        notification_key: format!("{}:+{overflow_count}-more", base.route.notification_key),
        message_id_hex: None,
    };
    NotificationPresentation {
        identifier: route.notification_key.clone(),
        thread_identifier: base.thread_identifier.clone(),
        title: NotificationText::AppName,
        body: NotificationText::MoreMessages {
            count: u32::try_from(overflow_count).unwrap_or(u32::MAX),
        },
        route,
        timestamp: base.timestamp,
        is_mention: contains_mention,
        account_id_hex: base.account_id_hex.clone(),
        category: None,
        sender_name: None,
        sender_account_id_hex: None,
        sender_picture_url: None,
        is_group_conversation: false,
    }
}

#[cfg(test)]
#[path = "policy_tests.rs"]
mod tests;
