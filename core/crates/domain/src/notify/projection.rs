// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/LocalNotificationProjection.swift and
// NotificationActionCategory.swift.
//! What one notification of MDK becomes: its title and body as data, where a tap goes, and what it may reveal.

use marmot_app::{NotificationTrigger, NotificationUpdate};
use serde::{Deserialize, Serialize};
use specta::Type;

use super::{
    mode::NotificationPreviewMode,
    sanitize::{
        compact_single_line, display_name, group_name, is_giphy_envelope, person_name,
        reaction_emoji, replacing_timestamp_tokens,
    },
    shared::{Shared, shared},
    text::{NotificationName, NotificationPreview, NotificationText},
};
use crate::chats::list::EpochMs;

/// The longest preview a notification shows.
pub const MAX_PREVIEW_LENGTH: usize = 240;

/// Where a tap on a notification goes.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NotificationRoute {
    pub account_ref: String,
    pub group_id_hex: String,
    /// The notification's own id: one that comes again replaces it.
    pub notification_key: String,
    /// The message to open at. None for invites and summaries.
    pub message_id_hex: Option<String>,
}

/// The actions a notification offers.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum NotificationCategory {
    /// Reply and mark as read: only a message with an id has them.
    Message,
}

impl NotificationCategory {
    /// Invites, notices and summaries have none: both actions need a message to act on.
    pub fn for_trigger(trigger: NotificationTrigger, message_id_hex: Option<&str>) -> Option<Self> {
        match trigger {
            NotificationTrigger::NewMessage => message_id_hex
                .filter(|id| !id.is_empty())
                .map(|_| Self::Message),
            NotificationTrigger::GroupInvite
            | NotificationTrigger::RemovedFromGroup
            | NotificationTrigger::MadeAdmin
            | NotificationTrigger::RemovedAsAdmin => None,
        }
    }
}

/// A notification ready to be shown.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NotificationPresentation {
    /// Shown again under the same id, it replaces the one before.
    pub identifier: String,
    /// Notifications of one conversation are grouped under this.
    pub thread_identifier: String,
    pub title: NotificationText,
    pub body: NotificationText,
    pub route: NotificationRoute,
    pub timestamp: EpochMs,
    /// Whether it mentions the account. A summary mentions it when any of its messages did.
    pub is_mention: bool,
    /// The receiving account.
    pub account_id_hex: String,
    pub category: Option<NotificationCategory>,
    /// The sender, for a conversation-style notification. None when the preview mode hides who it is from.
    pub sender_name: Option<NotificationName>,
    pub sender_account_id_hex: Option<String>,
    /// Only a message's sender has a picture, and only a public `https` one.
    pub sender_picture_url: Option<String>,
    pub is_group_conversation: bool,
}

/// What the sentences need from an update.
struct Content<'a> {
    trigger: NotificationTrigger,
    is_dm: bool,
    is_mention: bool,
    sender: NotificationName,
    group_name: Option<&'a str>,
    preview: Option<NotificationPreview>,
    reaction: Option<(String, Option<NotificationPreview>)>,
}

/// The notification for an update, or None for the account's own messages.
///
/// `nickname(receiver, sender)` is the user's own name for the sender, which wins over the sender's profile name.
/// `preview_mode` is the one place what a notification reveals is decided: every path builds its content here.
pub fn make_presentation(
    update: &NotificationUpdate,
    nickname: &dyn Fn(&str, &str) -> Option<String>,
    preview_mode: NotificationPreviewMode,
) -> Option<NotificationPresentation> {
    if update.is_from_self {
        return None;
    }
    let route = NotificationRoute {
        account_ref: update.account_ref.clone(),
        group_id_hex: update.group_id_hex.clone(),
        notification_key: notification_identifier(update),
        message_id_hex: update.message_id_hex.clone(),
    };
    // The user's own name for a person shared in the message.
    let shared_nickname = |person: &str| nickname(&update.account_id_hex, person);
    // A nickname that is nothing once made safe gives way to the profile name.
    let sender_nickname =
        display_name(nickname(&update.account_id_hex, &update.sender.account_id_hex).as_deref());
    let sender: NotificationName = person_name(
        &update.sender.account_id_hex,
        sender_nickname
            .as_deref()
            .or(update.sender.display_name.as_deref()),
    )
    .into();
    let reveals_content = preview_mode.reveals_message_content();
    let reveals_sender = preview_mode.reveals_sender_identity();
    let group = group_name(update.group_name.as_deref());
    let (title, body) = if reveals_sender {
        content_text(Content {
            trigger: update.trigger,
            is_dm: update.is_dm,
            is_mention: update.is_mention,
            sender: sender.clone(),
            group_name: group.as_deref(),
            preview: reveals_content
                .then(|| {
                    notification_preview(
                        update.preview_text.as_deref(),
                        update.sticker.is_some(),
                        &shared_nickname,
                    )
                })
                .flatten(),
            reaction: reveals_content
                .then(|| reaction_content(update, &shared_nickname))
                .flatten(),
        })
    } else {
        generic_content_text()
    };
    Some(NotificationPresentation {
        identifier: route.notification_key.clone(),
        thread_identifier: thread_identifier(update),
        title,
        body,
        route,
        timestamp: EpochMs(update.timestamp_ms),
        is_mention: update.is_mention,
        account_id_hex: update.account_id_hex.clone(),
        category: NotificationCategory::for_trigger(
            update.trigger,
            update.message_id_hex.as_deref(),
        ),
        sender_name: reveals_sender.then_some(sender),
        sender_account_id_hex: reveals_sender.then(|| update.sender.account_id_hex.clone()),
        // Checked as before a fetch, which refuses more than a profile's picture as the sign-up publishes it (Q5).
        sender_picture_url: (reveals_sender && update.trigger == NotificationTrigger::NewMessage)
            .then_some(update.sender.picture_url.as_deref())
            .flatten()
            .and_then(pc_rules::address::image_url)
            .map(String::from),
        is_group_conversation: reveals_sender && !update.is_dm,
    })
}

/// The same as a notification the app had nothing to show for, so a generic one does not tell that it had.
pub fn generic_content_text() -> (NotificationText, NotificationText) {
    (
        NotificationText::AppName,
        NotificationText::NewEncryptedMessage,
    )
}

fn content_text(content: Content<'_>) -> (NotificationText, NotificationText) {
    let group_title = |fallback: NotificationText| match content.group_name {
        Some(name) => NotificationText::GroupName {
            name: name.to_owned(),
        },
        None => fallback,
    };
    match content.trigger {
        NotificationTrigger::GroupInvite => (
            NotificationText::GroupInvite,
            match content.group_name {
                Some(group) => NotificationText::InvitationTo {
                    group: group.to_owned(),
                },
                None => NotificationText::OpenToViewInvite,
            },
        ),
        NotificationTrigger::RemovedFromGroup => (
            group_title(NotificationText::AppName),
            NotificationText::RemovedFromChat,
        ),
        NotificationTrigger::MadeAdmin => (
            group_title(NotificationText::AppName),
            NotificationText::NowAdmin,
        ),
        NotificationTrigger::RemovedAsAdmin => (
            group_title(NotificationText::AppName),
            NotificationText::NoLongerAdmin,
        ),
        NotificationTrigger::NewMessage => {
            let sender = content.sender;
            if let Some((emoji, target)) = content.reaction {
                if content.is_dm {
                    return (
                        NotificationText::Person { name: sender },
                        match target {
                            Some(target) => NotificationText::ReactedTo { emoji, target },
                            None => NotificationText::Reacted { emoji },
                        },
                    );
                }
                return (
                    group_title(NotificationText::GroupMessage),
                    match target {
                        Some(target) => NotificationText::SenderReactedTo {
                            sender,
                            emoji,
                            target,
                        },
                        None => NotificationText::SenderReacted { sender, emoji },
                    },
                );
            }
            if content.is_dm {
                return (
                    NotificationText::Person { name: sender },
                    match content.preview {
                        Some(preview) => NotificationText::Preview { preview },
                        None => NotificationText::NewEncryptedMessage,
                    },
                );
            }
            let body = match (content.is_mention, content.preview) {
                (true, Some(preview)) => NotificationText::MentionedYouWith { sender, preview },
                (true, None) => NotificationText::MentionedYou { sender },
                (false, Some(preview)) => NotificationText::SenderSaid { sender, preview },
                (false, None) => NotificationText::SentAMessage { sender },
            };
            (group_title(NotificationText::GroupMessage), body)
        }
    }
}

fn reaction_content(
    update: &NotificationUpdate,
    nickname: &dyn Fn(&str) -> Option<String>,
) -> Option<(String, Option<NotificationPreview>)> {
    let emoji = reaction_emoji(update.reaction_emoji.as_deref()?);
    if emoji.is_empty() {
        return None;
    }
    Some((
        emoji,
        notification_preview(update.reacted_to_preview.as_deref(), false, nickname),
    ))
}

/// A sticker's text is empty: its tag is the message. A GIF shows as one, never as its address; a shared location or
/// person as what it is (design audit P3). `nickname(person)` is the user's own name for a shared person.
fn notification_preview(
    raw: Option<&str>,
    is_sticker: bool,
    nickname: &dyn Fn(&str) -> Option<String>,
) -> Option<NotificationPreview> {
    if is_sticker && raw.is_none_or(str::is_empty) {
        return Some(NotificationPreview::Sticker);
    }
    let raw = raw?;
    if is_giphy_envelope(raw) {
        return Some(NotificationPreview::Gif);
    }
    match shared(raw) {
        Some(Shared::Location(_)) => return Some(NotificationPreview::Location),
        Some(Shared::Contact(person)) => {
            return Some(display_name(nickname(&person).as_deref()).map_or(
                NotificationPreview::Contact,
                NotificationPreview::ContactNamed,
            ));
        }
        None => {}
    }
    compact_single_line(Some(&replacing_timestamp_tokens(raw)), MAX_PREVIEW_LENGTH)
        .map(NotificationPreview::Text)
}

/// MDK's key, else one made of the account, the chat and the message (or the time).
pub fn notification_identifier(update: &NotificationUpdate) -> String {
    if !update.notification_key.is_empty() {
        return update.notification_key.clone();
    }
    match update.message_id_hex.as_deref().filter(|id| !id.is_empty()) {
        Some(message) => format!("{}:{}:{message}", update.account_ref, update.group_id_hex),
        None => format!(
            "{}:{}:{}",
            update.account_ref, update.group_id_hex, update.timestamp_ms
        ),
    }
}

pub fn thread_identifier(update: &NotificationUpdate) -> String {
    if update.conversation_key.is_empty() {
        format!("{}:{}", update.account_ref, update.group_id_hex)
    } else {
        update.conversation_key.clone()
    }
}

/// One account's unread aggregate, as MDK's unread summary has it.
#[derive(Clone, Copy, Debug, Default)]
pub struct UnreadTotals {
    pub unread_count: u64,
    /// Invitations and chats marked unread by hand: never counted in `unread_count`.
    pub attention_only_conversations: u64,
    pub has_unread: bool,
}

/// The one number an app icon shows for all accounts: unread messages plus chats that only want attention, at least
/// one for an account with something unread. It does not overflow.
pub fn application_badge_count(summaries: impl IntoIterator<Item = UnreadTotals>) -> u64 {
    summaries.into_iter().fold(0_u64, |total, summary| {
        let count = summary
            .unread_count
            .saturating_add(summary.attention_only_conversations);
        let contribution = if count == 0 && summary.has_unread {
            1
        } else {
            count
        };
        total.saturating_add(contribution)
    })
}

#[cfg(test)]
#[path = "projection_tests.rs"]
mod tests;
