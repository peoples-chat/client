// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatRow.swift (previewPresentation),
// SelectedChatPresentation.swift, ChatDeparturePresentation.swift, ChatRowStatusPresentation.swift in the same folder,
// and Core/MessagePreview.swift (the chat list's previews), as src/features/chats/preview.ts read them
//! What a chat row says: its title, the state beside it, its badge and its preview, as kinds. The page words each, and
//! reads no Nostr kind, membership or name of its own to choose them.

use std::collections::BTreeMap;

use cgka_traits::{
    agent_events::{MARMOT_APP_EVENT_KIND_AGENT_ITEM, MARMOT_APP_EVENT_KIND_AGENT_REQUEST},
    app_event::{
        MARMOT_APP_EVENT_KIND_CHAT, MARMOT_APP_EVENT_KIND_DELETE, MARMOT_APP_EVENT_KIND_EDIT,
        MARMOT_APP_EVENT_KIND_GROUP_SYSTEM, MARMOT_APP_EVENT_KIND_REACTION,
    },
    polls::MARMOT_APP_EVENT_KIND_POLL,
};
use nostr::prelude::{PublicKey, ToBech32};
use pc_rules::{
    content::{location, shared_contact},
    text::{compact_single_line as single_line, display_name, group_name, is_giphy_envelope},
};
use serde::Serialize;
use specta::Type;

use super::row::{
    ChatConversationKind, ChatListAttachmentKind, ChatListMessagePreview, ChatListRow,
    DeletionSource, GroupLifecycleState, GroupSystemEvent, PresentationSource, PresentationText,
    SelectedChatPreview,
};
use crate::ipc::{SelfMembership, redact};

/// A comment (NIP-22).
const KIND_COMMENT: u64 = 1111;

/// The kinds a preview says something of. It has no tags, so a deletion, reaction or edit counts as one without its
/// target.
const KNOWN_KINDS: [u64; 9] = [
    MARMOT_APP_EVENT_KIND_DELETE,
    MARMOT_APP_EVENT_KIND_REACTION,
    MARMOT_APP_EVENT_KIND_EDIT,
    MARMOT_APP_EVENT_KIND_CHAT,
    KIND_COMMENT,
    MARMOT_APP_EVENT_KIND_POLL,
    MARMOT_APP_EVENT_KIND_AGENT_ITEM,
    MARMOT_APP_EVENT_KIND_AGENT_REQUEST,
    MARMOT_APP_EVENT_KIND_GROUP_SYSTEM,
];

/// White Noise reads no more of a structured message.
const MAX_AGENT_JSON_BYTES: usize = 64 * 1024;

/// How long a line of a preview, a question or an agent's text is.
const PREVIEW_LENGTH: usize = 140;
const QUESTION_LENGTH: usize = 1024;

/// What the account calls people, and which account it is.
#[derive(Clone, Default)]
pub struct RowNames {
    /// The account's id, lowercase. None: not known, so no message is its own.
    pub own: Option<String>,
    /// The names it gave, by account id, lowercase (`NicknameSnapshot::given_by`).
    pub nicknames: BTreeMap<String, String>,
}

impl RowNames {
    pub fn new(own: &str, nicknames: BTreeMap<String, String>) -> Self {
        Self {
            own: Some(own.to_lowercase()),
            nicknames,
        }
    }

    fn nickname(&self, id: &str) -> Option<String> {
        self.nicknames.get(&id.to_lowercase()).cloned()
    }

    fn is_own(&self, id: &str) -> bool {
        self.own
            .as_deref()
            .is_some_and(|own| own.eq_ignore_ascii_case(id))
    }
}

/// What a row is called.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ChatTitle {
    /// The name the account gave the other person of a chat called by their name.
    Nickname {
        name: String,
    },
    /// Stored in English; the page says it in the reader's language (#395).
    NoteToSelf,
    /// A chat of two whose other person has no name that may be shown.
    UnknownUser,
    Named {
        name: String,
    },
    UnnamedGroup,
    Unavailable,
}
redact!(ChatTitle);

/// The state beside a row's title.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RowStatus {
    Disbanding,
    Disbanded,
    Leaving,
    Left,
    Removed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RowBadge {
    Invitation,
    /// Also for a chat the user marked unread, with a count of 0.
    Unread {
        count: u32,
    },
}

/// What a message or a draft carries.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Attachments {
    pub kind: Option<ChatListAttachmentKind>,
    pub count: u32,
}

impl Attachments {
    fn of(kind: Option<ChatListAttachmentKind>, count: u32) -> Option<Self> {
        (kind.is_some() || count > 0).then_some(Self { kind, count })
    }
}

/// Who a message is from, as a row says it.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PreviewSender {
    /// The account, from this device or another.
    You,
    /// Somebody else in a group: the account's name for them first, then their own. None: no name may be shown.
    Member { name: Option<String> },
    /// The other person of a chat of two.
    Peer,
}
redact!(PreviewSender);

/// What the last message is, as a row says it.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PreviewContent {
    /// A chat message that is nothing but a place.
    Location,
    /// A chat message that is nothing but a person, as `npub`.
    Contact {
        npub: String,
    },
    Deleted {
        by_admin: bool,
    },
    /// A kind the app cannot show.
    Unsupported,
    Sticker,
    /// No text: its attachments, or none.
    NoText {
        attachments: Option<Attachments>,
    },
    /// What happened in the group, when MDK read it. The page words it, and says nothing for a member's claim.
    GroupSystem {
        event: Option<Box<GroupSystemEvent>>,
        sender: String,
    },
    /// An agent's progress: its line, or none.
    Agent {
        text: Option<String>,
    },
    Poll {
        question: Option<String>,
    },
    Gif,
    /// Its first line. None: nothing that shows.
    Text {
        text: Option<String>,
    },
}
redact!(PreviewContent);

/// What a row's preview says.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RowSaying {
    /// A request to leave that has not resolved.
    Leaving,
    Left,
    Removed,
    /// An invitation: who it is from is the row's title (the design's request row, 5.2.1).
    Request,
    /// The user's draft: its first line, or its attachments.
    Draft {
        text: Option<String>,
        attachments: Option<Attachments>,
    },
    /// No message yet.
    Empty,
    /// The last message, unless the time in the row's `expiresAtMs` has come. `attachments` are those of a message
    /// that was not deleted, for its icon.
    Message {
        from: PreviewSender,
        content: PreviewContent,
        attachments: Option<Attachments>,
    },
}
redact!(RowSaying);

/// An ended membership counts before a request to leave that has not resolved, and before an invitation.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Departure {
    Leaving,
    Left,
    Removed,
    PendingInvite,
}

fn departure_of(row: &ChatListRow) -> Option<Departure> {
    match row.self_membership {
        SelfMembership::Left => Some(Departure::Left),
        SelfMembership::Removed | SelfMembership::DeviceRemoved => Some(Departure::Removed),
        SelfMembership::Member if row.leave_request_pending => Some(Departure::Leaving),
        SelfMembership::Member => row.pending_confirmation.then_some(Departure::PendingInvite),
    }
}

pub fn status_of(row: &ChatListRow) -> Option<RowStatus> {
    if row.disbanding {
        return Some(RowStatus::Disbanding);
    }
    if row.lifecycle_state == GroupLifecycleState::Disbanded {
        return Some(RowStatus::Disbanded);
    }
    match departure_of(row)? {
        Departure::Leaving => Some(RowStatus::Leaving),
        Departure::Left => Some(RowStatus::Left),
        Departure::Removed => Some(RowStatus::Removed),
        Departure::PendingInvite => None,
    }
}

pub fn badge_of(row: &ChatListRow) -> Option<RowBadge> {
    if row.pending_confirmation {
        return Some(RowBadge::Invitation);
    }
    (row.has_unread || row.manually_marked_unread).then_some(RowBadge::Unread {
        count: row.unread_count,
    })
}

/// A chat that is called by the other person's name is called by the account's name for them.
pub fn title_of(
    title: &PresentationText,
    source: PresentationSource,
    peer: Option<&str>,
    note_to_self: bool,
    names: &RowNames,
) -> ChatTitle {
    let by_peer = matches!(
        source,
        PresentationSource::PeerProfile | PresentationSource::PeerFallback
    );
    if by_peer && let Some(name) = peer.and_then(|peer| names.nickname(peer)) {
        return ChatTitle::Nickname { name };
    }
    if note_to_self {
        return ChatTitle::NoteToSelf;
    }
    match title {
        PresentationText::Literal { .. } if source == PresentationSource::PeerFallback => {
            ChatTitle::UnknownUser
        }
        PresentationText::Literal { text } => {
            group_name(Some(text)).map_or(ChatTitle::UnnamedGroup, |name| ChatTitle::Named { name })
        }
        PresentationText::UnnamedGroup { .. } => ChatTitle::UnnamedGroup,
        PresentationText::UnavailableConversation => ChatTitle::Unavailable,
    }
}

pub fn saying_of(row: &ChatListRow, preview: &SelectedChatPreview, names: &RowNames) -> RowSaying {
    match departure_of(row) {
        Some(Departure::Leaving) => return RowSaying::Leaving,
        Some(Departure::Left) => return RowSaying::Left,
        Some(Departure::Removed) => return RowSaying::Removed,
        // Also when MDK selected a message: what was written is read in the request, where it is not marked read.
        Some(Departure::PendingInvite) => return RowSaying::Request,
        None => {}
    }
    if let SelectedChatPreview::Draft { draft } = preview {
        let text = single_line(Some(&draft.text), PREVIEW_LENGTH);
        let attachments = Attachments::of(draft.attachment_kind, draft.attachment_count);
        if text.is_some() || attachments.is_some() {
            return RowSaying::Draft { text, attachments };
        }
    }
    let Some(message) = row.last_message.as_ref() else {
        return RowSaying::Empty;
    };
    if *preview == SelectedChatPreview::Empty {
        return RowSaying::Empty;
    }
    let from = if names.is_own(&message.sender) {
        PreviewSender::You
    } else if row.conversation_kind == ChatConversationKind::Group {
        PreviewSender::Member {
            name: names
                .nickname(&message.sender)
                .or_else(|| display_name(message.sender_display_name.as_deref())),
        }
    } else {
        PreviewSender::Peer
    };
    let attachments = (!message.deleted)
        .then(|| Attachments::of(message.attachment_kind, message.attachment_count))
        .flatten();
    RowSaying::Message {
        from,
        content: content_of(message),
        attachments,
    }
}

/// A chat message that is nothing but a place or a person is drawn as a card, so the row says what it is rather than the
/// link (design audit P3).
fn shared(message: &ChatListMessagePreview) -> Option<PreviewContent> {
    if message.deleted
        || message.kind != MARMOT_APP_EVENT_KIND_CHAT
        || message.sticker.is_some()
        || message.attachment_count > 0
    {
        return None;
    }
    if location(&message.plaintext).is_some() {
        return Some(PreviewContent::Location);
    }
    let id = shared_contact(&message.plaintext)?;
    let npub = PublicKey::from_hex(&id).ok()?.to_bech32().ok()?;
    Some(PreviewContent::Contact { npub })
}

fn content_of(message: &ChatListMessagePreview) -> PreviewContent {
    if let Some(shared) = shared(message) {
        return shared;
    }
    if message.deleted {
        return PreviewContent::Deleted {
            by_admin: message.deletion_source == DeletionSource::Admin,
        };
    }
    if !KNOWN_KINDS.contains(&message.kind) {
        return PreviewContent::Unsupported;
    }
    if message.kind == MARMOT_APP_EVENT_KIND_GROUP_SYSTEM {
        return PreviewContent::GroupSystem {
            event: message.group_system.clone().map(Box::new),
            sender: message.sender.clone(),
        };
    }
    if message.plaintext.is_empty() {
        if message.sticker.is_some() {
            return PreviewContent::Sticker;
        }
        return PreviewContent::NoText {
            attachments: Attachments::of(message.attachment_kind, message.attachment_count),
        };
    }
    match message.kind {
        MARMOT_APP_EVENT_KIND_AGENT_ITEM | MARMOT_APP_EVENT_KIND_AGENT_REQUEST => {
            PreviewContent::Agent {
                text: agent_text(&message.plaintext),
            }
        }
        MARMOT_APP_EVENT_KIND_POLL => PreviewContent::Poll {
            question: single_line(Some(&message.plaintext), QUESTION_LENGTH),
        },
        _ if is_giphy_envelope(message.plaintext.trim()) => PreviewContent::Gif,
        _ => PreviewContent::Text {
            text: single_line(Some(&message.plaintext), PREVIEW_LENGTH),
        },
    }
}

/// The text of an agent's progress message, which is JSON.
fn agent_text(plaintext: &str) -> Option<String> {
    if plaintext.len() > MAX_AGENT_JSON_BYTES {
        return None;
    }
    let payload: serde_json::Value = serde_json::from_str(plaintext).ok()?;
    let fields = payload.as_object()?;
    let line = |name: &str| {
        single_line(
            fields.get(name).and_then(serde_json::Value::as_str),
            PREVIEW_LENGTH,
        )
    };
    line("text").or_else(|| line("preview"))
}

#[cfg(test)]
#[path = "saying_tests.rs"]
mod tests;
