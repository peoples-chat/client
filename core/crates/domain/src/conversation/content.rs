// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/MessageSemantics.swift, AgentEventPresentation.swift, and
// in Conversation/: MessageOwnership.swift, TimelineStore.swift (durableRowStatus), UnsupportedEventPresentation.swift,
// SharedLocationPresentation.swift and GiphyRemoteMedia.swift, as src/features/conversation/messages/rules.ts read them
//! What a message is, whose it is and how far it got: the page draws a message from these and reads no Nostr kind, tag or
//! invalidation of its own.

use cgka_traits::{
    agent_events::{MARMOT_APP_EVENT_KIND_AGENT_ITEM, MARMOT_APP_EVENT_KIND_AGENT_REQUEST},
    app_event::{
        MARMOT_APP_EVENT_KIND_CHAT, MARMOT_APP_EVENT_KIND_DELETE, MARMOT_APP_EVENT_KIND_EDIT,
        MARMOT_APP_EVENT_KIND_GROUP_SYSTEM, MARMOT_APP_EVENT_KIND_REACTION,
    },
    polls::MARMOT_APP_EVENT_KIND_POLL,
};
use marmot_app as app;
use nostr::prelude::{PublicKey, ToBech32};
use pc_rules::{
    content::{Coordinates, location, remote_gif, shared_contact},
    text::single_line,
};
use serde::Serialize;
use specta::Type;

use crate::ipc::redact;

/// A comment (NIP-22). One of a thread is a chat message; another app's is not.
const KIND_COMMENT: u64 = 1111;

/// What a message is, as it is drawn.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum MessageContent {
    /// A text, with or without attachments or a sticker. Its words are in `body`.
    Text,
    /// A text that is nothing but a place. The coordinates have a dot and six decimals.
    Location { latitude: String, longitude: String },
    /// A text that is nothing but a person.
    Contact {
        account_id_hex: String,
        npub: String,
    },
    /// A text that is a GIF at GIPHY. It is loaded only when the reader asks for it.
    RemoteGif {
        url: String,
        /// Who made it.
        attribution: Option<String>,
        /// A film or WebP of an older app cannot be had without GIPHY's key.
        playable: bool,
    },
    /// Its question and answers are in `poll`; none there is a poll that cannot be shown.
    Poll,
    /// What an agent does, in a bubble.
    AgentActivity { text: String, status: AgentStatus },
    /// What an agent did, as a line.
    AgentOperation {
        text: String,
        label: Option<String>,
        operation: AgentOperation,
    },
    /// A change of the group, as a line. What changed is in `groupSystem`.
    System,
    /// A call that is over, as a line, when the message has a `call`.
    Call,
    /// An event of another app: a card that says so, and the event itself.
    Unsupported {
        #[specta(type = u32)]
        kind: u64,
        title: Option<String>,
        summary: Option<String>,
        /// The event as Nostr writes it, a tag on each line. It is not signed.
        json: String,
    },
    /// What is no longer there to show. `deletionSource` says who took it away.
    Deleted,
    /// Nothing is drawn: a reaction, a deletion or an edit is in another message, and an agent's event that cannot be read
    /// says nothing.
    Hidden,
}
redact!(MessageContent);

/// How far an agent got.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum AgentStatus {
    Thinking,
    /// The status as the agent said it.
    Working {
        label: Option<String>,
    },
    Done,
    Other {
        label: Option<String>,
    },
}

/// What kind of thing an agent did.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AgentOperation {
    ToolCall,
    Approval,
    Hook,
    Handoff,
    Delivery,
    Other,
}

/// How far a message got. One that another device of the account sent is sent, unless it was invalidated.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Delivery {
    Received,
    Sending,
    Sent,
    Failed,
}

/// The fields of a row this reads.
pub(crate) struct Row<'a> {
    pub kind: u64,
    pub deleted: bool,
    pub plaintext: &'a str,
    pub tags: &'a [Vec<String>],
    pub in_thread: bool,
    /// MDK read the text as a chat message's.
    pub parsed: bool,
    pub message_id_hex: &'a str,
    pub sender: &'a str,
    pub timeline_at: u64,
}

impl<'a> Row<'a> {
    pub(crate) fn of(row: &'a app::TimelineMessageRecord, parsed: bool) -> Self {
        Self {
            kind: row.kind,
            deleted: row.deleted,
            plaintext: &row.plaintext,
            tags: &row.tags,
            in_thread: row.thread.is_some(),
            parsed,
            message_id_hex: &row.message_id_hex,
            sender: &row.sender,
            timeline_at: row.timeline_at,
        }
    }
}

/// What kind of message a row is, before what its text says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Kind {
    Chat,
    Poll,
    AgentActivity,
    AgentOperation,
    System,
    Call,
    Unsupported,
    /// A reaction, deletion or edit: it is in another message.
    Control,
}

/// A comment of another app is not a message of a thread. A window has no tags of one, but MDK parses the text of a thread
/// message only.
pub(crate) fn kind_of(kind: u64, in_thread: bool, parsed: bool) -> Kind {
    match kind {
        MARMOT_APP_EVENT_KIND_CHAT => Kind::Chat,
        KIND_COMMENT if in_thread || parsed => Kind::Chat,
        MARMOT_APP_EVENT_KIND_POLL => Kind::Poll,
        MARMOT_APP_EVENT_KIND_AGENT_ITEM => Kind::AgentActivity,
        MARMOT_APP_EVENT_KIND_AGENT_REQUEST => Kind::AgentOperation,
        MARMOT_APP_EVENT_KIND_GROUP_SYSTEM => Kind::System,
        kind if crate::calls::is_call_signal(kind) => Kind::Call,
        MARMOT_APP_EVENT_KIND_DELETE
        | MARMOT_APP_EVENT_KIND_REACTION
        | MARMOT_APP_EVENT_KIND_EDIT => Kind::Control,
        _ => Kind::Unsupported,
    }
}

/// What a row is, as it is drawn.
pub(crate) fn content(row: &Row<'_>) -> MessageContent {
    let kind = kind_of(row.kind, row.in_thread, row.parsed);
    if row.deleted {
        return match kind {
            Kind::Chat | Kind::Poll | Kind::Unsupported | Kind::AgentActivity => {
                MessageContent::Deleted
            }
            Kind::System => MessageContent::System,
            Kind::Call => MessageContent::Call,
            Kind::AgentOperation | Kind::Control => MessageContent::Hidden,
        };
    }
    match kind {
        Kind::Chat => text_content(row.plaintext),
        Kind::Poll => MessageContent::Poll,
        Kind::AgentActivity | Kind::AgentOperation => {
            agent_event(kind, row.plaintext).unwrap_or(MessageContent::Hidden)
        }
        Kind::System => MessageContent::System,
        Kind::Call => MessageContent::Call,
        Kind::Unsupported => unsupported(row),
        Kind::Control => MessageContent::Hidden,
    }
}

/// A text that is a place, a person or a GIF, in that order; else a text.
fn text_content(text: &str) -> MessageContent {
    if let Some(at) = location(text) {
        return MessageContent::Location {
            latitude: Coordinates::text(at.latitude),
            longitude: Coordinates::text(at.longitude),
        };
    }
    if let Some(account_id_hex) = shared_contact(text)
        && let Some(npub) = PublicKey::from_hex(&account_id_hex)
            .ok()
            .and_then(|key| key.to_bech32().ok())
    {
        return MessageContent::Contact {
            account_id_hex,
            npub,
        };
    }
    if let Some(gif) = remote_gif(text) {
        let playable = gif.playable();
        return MessageContent::RemoteGif {
            url: gif.url,
            attribution: gif.attribution,
            playable,
        };
    }
    MessageContent::Text
}

/// Also what another device of the account sent, which MDK records as received.
pub(crate) fn is_mine(direction: &str, sender: &str, own: Option<&str>) -> bool {
    direction == "sent" || own.is_some_and(|own| sender.eq_ignore_ascii_case(own))
}

/// A send that a recipient confirmed is sent, also when it was invalidated (question Q4 of docs/core-split/README.md):
/// MDK 0.24 takes the invalidation away itself (mdk#1291).
pub(crate) fn delivery(row: &app::TimelineMessageRecord, own: Option<&str>) -> Delivery {
    let invalidated = row.invalidation_status.is_some();
    if row.direction != "sent" {
        // Another device sent it, so it is not pending here.
        return if is_mine(&row.direction, &row.sender, own) && !invalidated {
            Delivery::Sent
        } else {
            Delivery::Received
        };
    }
    if row.recipient_confirmed {
        Delivery::Sent
    } else if invalidated {
        Delivery::Failed
    } else if row.source_message_id_hex.is_none() {
        Delivery::Sending
    } else {
        Delivery::Sent
    }
}

// Agents

/// White Noise reads no more of a structured message.
const MAX_AGENT_JSON_BYTES: usize = 64 * 1024;

fn agent_event(kind: Kind, plaintext: &str) -> Option<MessageContent> {
    if plaintext.len() > MAX_AGENT_JSON_BYTES {
        return None;
    }
    let payload: serde_json::Value = serde_json::from_str(plaintext).ok()?;
    let fields = payload.as_object()?;
    let field = |name: &str| fields.get(name).and_then(serde_json::Value::as_str);
    let normal = |name: &str| {
        field(name)
            .map(|value| value.trim().to_lowercase())
            .filter(|value| !value.is_empty())
    };
    let text = single_line(field("text"), 140).or_else(|| single_line(field("preview"), 140))?;
    Some(if kind == Kind::AgentActivity {
        MessageContent::AgentActivity {
            text,
            status: activity(normal("status")),
        }
    } else {
        let name = normal("name");
        let event_type = normal("event_type");
        let label = match &name {
            Some(name) => single_line(Some(&name.replace('_', " ")), 80),
            None => event_type
                .as_deref()
                .and_then(|event| single_line(Some(&capitalized(event)), 80)),
        };
        MessageContent::AgentOperation {
            text,
            label,
            operation: match event_type.as_deref() {
                Some("tool_call") => AgentOperation::ToolCall,
                Some("approval") => AgentOperation::Approval,
                Some("hook") => AgentOperation::Hook,
                Some("handoff") => AgentOperation::Handoff,
                Some("delivery") => AgentOperation::Delivery,
                _ => AgentOperation::Other,
            },
        }
    })
}

/// Words, each with a capital.
fn capitalized(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut start = true;
    for character in raw.chars() {
        let character = if character == '_' { ' ' } else { character };
        if start && character.is_alphabetic() {
            out.extend(character.to_uppercase());
        } else {
            out.push(character);
        }
        start = character.is_whitespace();
    }
    out
}

fn activity(status: Option<String>) -> AgentStatus {
    match status.as_deref() {
        Some("thinking") => AgentStatus::Thinking,
        Some(working @ ("running" | "started" | "in_progress")) => AgentStatus::Working {
            label: single_line(Some(&capitalized(working)), 80),
        },
        Some("done" | "completed" | "finished") => AgentStatus::Done,
        other => AgentStatus::Other {
            label: other.and_then(|status| single_line(Some(&capitalized(status)), 80)),
        },
    }
}

// Events of other apps

fn unsupported(row: &Row<'_>) -> MessageContent {
    let first = |name: &str| {
        row.tags
            .iter()
            .find(|values| values.len() > 1 && values[0] == name)
            .map(|values| values[1].as_str())
    };
    MessageContent::Unsupported {
        kind: row.kind,
        title: single_line(first("subject").or_else(|| first("title")), 120),
        summary: single_line(first("alt"), 280),
        json: event_json(row),
    }
}

/// The event as Nostr writes it, a tag on each line.
fn event_json(row: &Row<'_>) -> String {
    let text = |value: &str| serde_json::to_string(value).unwrap_or_default();
    let tags = if row.tags.is_empty() {
        "[]".to_owned()
    } else {
        let lines: Vec<String> = row
            .tags
            .iter()
            .map(|values| {
                let values: Vec<String> = values.iter().map(|value| text(value)).collect();
                format!("    [{}]", values.join(", "))
            })
            .collect();
        format!("[\n{}\n  ]", lines.join(",\n"))
    };
    format!(
        "{{\n  \"id\": {},\n  \"pubkey\": {},\n  \"created_at\": {},\n  \"kind\": {},\n  \"tags\": {},\n  \"content\": {}\n}}",
        text(row.message_id_hex),
        text(row.sender),
        row.timeline_at,
        row.kind,
        tags,
        text(row.plaintext),
    )
}

#[cfg(test)]
#[path = "content_tests.rs"]
mod tests;
