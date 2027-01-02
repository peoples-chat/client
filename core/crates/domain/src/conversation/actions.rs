// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageMutationPresentation.swift
// (MessageEditingPolicy, MessageDeletePolicy), ConversationViewModel.swift (deleteCapability), ConversationView.swift
// (canReply) and Core/MessagePreview.swift (canCopyFromMessageMenu); whitenoise-mac/whitenoise-mac/Models/
// MessengerModels.swift (MessageItem.canForward); whitenoise-linux/app/menus.odin (which rows offer Reply)
//! What can be done with a message, as far as the message decides. What the account may do in the chat decides the
//! rest (`canSend` and `canModerate` of a window's capabilities), and the page joins the two: one message is shown in a
//! window, in a gallery and in a search, and the chat's state is the window's.

use serde::Serialize;
use specta::Type;

use super::{MessageContent, content::Delivery, timeline::TimelineMessageRecord};

/// MDK's word for a message that never left this device.
const LOCAL_PUBLISH_FAILED: &str = "local_publish_failed";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MessageActions {
    /// It did not go out: it can be sent again.
    pub retry: bool,
    /// Where the account can send. A thread message is answered in its thread, since a reply cannot carry its tags.
    pub reply: bool,
    /// Text, a captioned attachment and an attachment alone. Not a poll, nor a sticker.
    pub forward: bool,
    pub copy: bool,
    /// Where the account can send. MDK edits a chat message of its sender that reached the group, and no comment.
    pub edit: bool,
    pub delete: Deletion,
    /// A poll that is open and reached the group, where the account can send. One a recipient confirmed reached it, also
    /// when it was invalidated (question Q4).
    pub vote: bool,
}

/// How a message can be deleted.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Deletion {
    /// It is deleted already, or it is no message MDK has.
    #[default]
    None,
    /// It never left this device: nobody has it, so it is discarded, not deleted. MDK discards no other row.
    Discard,
    /// From this device only.
    ForMe,
    /// The account's own: from this device, and for everyone where the account can send.
    Own,
    /// Somebody else's chat message that reached the group: from this device, and for everyone by an admin of a group
    /// (MDK: `send_app_event_with_context`), where the account can send.
    Moderated,
}

fn is_message_id(id: &str) -> bool {
    id.len() == 64
        && id
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn is_text(content: &MessageContent) -> bool {
    matches!(
        content,
        MessageContent::Text
            | MessageContent::Location { .. }
            | MessageContent::Contact { .. }
            | MessageContent::RemoteGif { .. }
    )
}

/// An attachment that is not the picture of a custom emoji drawn in the text: those are not forwarded.
fn has_content_media(record: &TimelineMessageRecord) -> bool {
    (0..record.media.len()).any(|index| !record.emoji_pictures.contains(&index))
}

/// What the message allows. `record` is complete but for its actions.
pub(crate) fn actions_of(record: &TimelineMessageRecord) -> MessageActions {
    let content = &record.content;
    let has_text = !record.plaintext.trim().is_empty();
    let copy =
        !record.deleted && (has_text || matches!(content, MessageContent::Unsupported { .. }));
    let retry = record.delivery == Delivery::Failed;
    if record.deleted || !is_message_id(&record.message_id_hex) {
        return MessageActions {
            retry,
            copy,
            ..MessageActions::default()
        };
    }
    let valid = record.invalidation_status.is_none();
    let chat = is_text(content) && record.thread.is_none();
    let unsent = record.direction == "sent"
        && record.invalidation_status.as_deref() == Some(LOCAL_PUBLISH_FAILED)
        && !record.recipient_confirmed;
    let delete = if record.mine {
        if unsent {
            Deletion::Discard
        } else {
            Deletion::Own
        }
    } else if chat && valid {
        Deletion::Moderated
    } else {
        Deletion::ForMe
    };
    MessageActions {
        retry,
        reply: record.thread.is_none(),
        forward: is_text(content) && (has_text || has_content_media(record)),
        copy,
        edit: record.mine && chat && valid,
        delete,
        vote: record.poll.as_ref().is_some_and(|poll| poll.open)
            && matches!(record.delivery, Delivery::Sent | Delivery::Received),
    }
}

#[cfg(test)]
#[path = "actions_tests.rs"]
mod tests;
