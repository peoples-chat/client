// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/timeline.rs (rows),
// conversation_window.rs (what a window shows of a row) and history_import.rs (where a row came from).
//! One message of a conversation. Names and fields are those of MarmotKit's `…Ffi` records.

use std::borrow::Cow;

use cgka_traits::app_event::MARMOT_APP_EVENT_KIND_CHAT;
use marmot_app as app;
use serde::Serialize;
use specta::Type;

use super::{
    actions::{MessageActions, actions_of},
    content::{Delivery, MessageContent, Row, content, delivery, is_mine},
    custom_emoji::{TextRun, pictures, runs},
    markdown::{MessageBody, message_body},
    media::{MediaAttachmentOutcome, timeline_media_outcomes},
};
use crate::{
    chats::list::{DeletionSource, GroupSystemEvent, StickerRef},
    ipc::{MessageTag, U64Text, from_native, message_tags, redact},
};

/// A count that is only shown.
pub(super) fn count(value: u64) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

from_native! {
    #[derive(serde::Deserialize)]
    PollType from app::PollType { SingleChoice, MultipleChoice }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
pub struct PollOptionResult {
    pub id: String,
    pub label: String,
    pub votes: u32,
}
redact!(PollOptionResult);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PollProjection {
    pub question: String,
    pub options: Vec<PollOptionResult>,
    pub poll_type: PollType,
    pub participants: u32,
    /// What this account voted for.
    pub local_selection: Vec<String>,
    /// What the account voted for since, on its way until MDK shows it (`voteInPoll`, conversation/mutations/pending.rs).
    /// Only a window's rows have it.
    pub pending_selection: Option<Vec<String>>,
    pub creator: String,
    #[specta(type = Option<u32>)]
    pub ends_at: Option<u64>,
    pub open: bool,
}
redact!(PollProjection);

impl From<app::PollProjection> for PollProjection {
    fn from(value: app::PollProjection) -> Self {
        Self {
            question: value.question,
            options: value
                .options
                .into_iter()
                .map(|option| PollOptionResult {
                    id: option.id,
                    label: option.label,
                    votes: count(option.votes),
                })
                .collect(),
            poll_type: value.poll_type.into(),
            participants: count(value.participants),
            local_selection: value.local_selection,
            pending_selection: None,
            creator: value.creator,
            ends_at: value.ends_at,
            open: value.open,
        }
    }
}

/// A message's place in a thread. A screen without threads ignores it and quotes `replyToMessageIdHex`.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TimelineThreadRef {
    pub root_message_id_hex: String,
    /// The message this one answers: the root for the first level.
    pub parent_message_id_hex: String,
}
redact!(TimelineThreadRef);

impl From<app::TimelineThreadRef> for TimelineThreadRef {
    fn from(value: app::TimelineThreadRef) -> Self {
        Self {
            root_message_id_hex: value.root_message_id_hex,
            parent_message_id_hex: value.parent_message_id_hex,
        }
    }
}

/// The message a reply quotes.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TimelineReplyPreview {
    pub message_id_hex: String,
    pub reply_to_message_id_hex: Option<String>,
    pub sender: String,
    pub plaintext: String,
    /// What a bubble draws of the text.
    pub body: MessageBody,
    #[specta(type = u32)]
    pub kind: u64,
    /// What the message is, as for the row itself.
    pub content: MessageContent,
    pub sticker: Option<StickerRef>,
    pub media: Vec<MediaAttachmentOutcome>,
    pub deleted: bool,
    pub deletion_source: DeletionSource,
    /// As for the row itself. The content is kept: the screens decide what they show.
    pub invalidation_status: Option<String>,
    pub thread: Option<TimelineThreadRef>,
}
redact!(TimelineReplyPreview);

impl From<app::TimelineReplyPreview> for TimelineReplyPreview {
    fn from(value: app::TimelineReplyPreview) -> Self {
        let body = message_body(value.kind, &value.tags, &value.plaintext);
        Self {
            content: content(&Row {
                kind: value.kind,
                deleted: value.deleted,
                plaintext: &value.plaintext,
                tags: &value.tags,
                in_thread: value.thread.is_some(),
                parsed: body.parsed,
                message_id_hex: &value.message_id_hex,
                sender: &value.sender,
                timeline_at: 0,
            }),
            body,
            media: timeline_media_outcomes(value.media.as_ref(), value.source_epoch),
            sticker: native_sticker(value.kind, &value.tags, value.deleted).map(presented_sticker),
            message_id_hex: value.message_id_hex,
            reply_to_message_id_hex: value.reply_to_message_id_hex,
            sender: value.sender,
            plaintext: value.plaintext,
            kind: value.kind,
            deleted: value.deleted,
            deletion_source: value.deletion_source.into(),
            invalidation_status: value.invalidation_status,
            thread: value.thread.map(Into::into),
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TimelineEditSummary {
    pub edit_count: u32,
    pub latest_edit_message_id_hex: String,
    #[specta(type = u32)]
    pub edited_at: u64,
}
redact!(TimelineEditSummary);

impl From<app::TimelineEditSummary> for TimelineEditSummary {
    fn from(value: app::TimelineEditSummary) -> Self {
        Self {
            edit_count: count(value.edit_count),
            latest_edit_message_id_hex: value.latest_edit_message_id_hex,
            edited_at: value.edited_at,
        }
    }
}

/// The device a message was imported from.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HistoryImportSource {
    pub device_slot_id_hex: String,
    /// Empty when it has no name, is no longer linked or is not known yet: "another device".
    pub device_label: String,
}
redact!(HistoryImportSource);

impl From<app::HistoryImportSource> for HistoryImportSource {
    fn from(value: app::HistoryImportSource) -> Self {
        Self {
            device_slot_id_hex: value.device_slot_id_hex,
            device_label: value.device_label,
        }
    }
}

/// Which backup a message came from. It does not prove who wrote the message.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BackupHistorySource {
    pub recovery_public_key_hex: String,
    pub backup_id_hex: String,
    pub head_sha256_hex: String,
    #[specta(type = u32)]
    pub written_at: u64,
}
redact!(BackupHistorySource);

/// Where an imported message came from. A backup has no device.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum HistoryImportProvenance {
    Device { device_slot_id_hex: String },
    Backup { source: BackupHistorySource },
}
redact!(HistoryImportProvenance);

impl From<app::HistoryImportProvenance> for HistoryImportProvenance {
    fn from(value: app::HistoryImportProvenance) -> Self {
        match value {
            app::HistoryImportProvenance::Device(slot) => Self::Device {
                device_slot_id_hex: hex::encode(slot),
            },
            app::HistoryImportProvenance::Backup(source) => Self::Backup {
                source: BackupHistorySource {
                    recovery_public_key_hex: hex::encode(source.recovery_public_key),
                    backup_id_hex: hex::encode(source.backup_id),
                    head_sha256_hex: hex::encode(source.head_sha256),
                    written_at: source.written_at,
                },
            },
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TimelineMessageRecord {
    /// What this device called the message when it sent it. Absent for others' messages.
    pub client_token: Option<String>,
    pub has_reports: bool,
    pub poll: Option<PollProjection>,
    pub message_id_hex: String,
    /// Absent for an own message that has not been delivered: it is pending or failed, unless `recipientConfirmed`.
    /// To deliver it, retry the group's convergence; do not send the text again.
    pub source_message_id_hex: Option<String>,
    pub source_epoch: Option<U64Text>,
    /// Unknown when absent; 0 is off.
    #[specta(type = Option<u32>)]
    pub retention_seconds: Option<u64>,
    /// Do not work it out from anything else.
    #[specta(type = Option<u32>)]
    pub retention_expires_at: Option<u64>,
    /// `sent`, `received` or `system`.
    pub direction: String,
    pub group_id_hex: String,
    pub sender: String,
    /// The text after the accepted edits, with its Markdown.
    pub plaintext: String,
    /// What a bubble draws of the text: made safe, bounded, and each link with what pressing it does.
    pub body: MessageBody,
    #[specta(type = u32)]
    pub kind: u64,
    /// Of a custom event all tags, of a chat message the `emoji` tags, else none.
    pub tags: Vec<MessageTag>,
    /// What the message is, as it is drawn. Read it, not `kind`.
    pub content: MessageContent,
    /// The text cut where it draws a custom emoji. None when it draws none: then the text is drawn as any other.
    pub text_runs: Option<Vec<TextRun>>,
    /// The places of the attachments that are pictures of custom emoji. They are not forwarded.
    #[specta(type = Vec<u32>)]
    pub emoji_pictures: Vec<usize>,
    /// The account's own, also from another of its devices.
    pub mine: bool,
    pub delivery: Delivery,
    /// What can be done with it, as far as the message decides.
    pub actions: MessageActions,
    pub sticker: Option<StickerRef>,
    #[specta(type = u32)]
    pub timeline_at: u64,
    /// When this device saw the message.
    #[specta(type = u32)]
    pub received_at: u64,
    /// What a screen without threads quotes.
    pub reply_to_message_id_hex: Option<String>,
    pub reply_preview: Option<TimelineReplyPreview>,
    pub thread: Option<TimelineThreadRef>,
    /// In its thread it quotes what it answers, as it names it in a `q` tag. One that does not quotes nothing there;
    /// outside its thread it quotes `replyToMessageIdHex`, as a client without threads does.
    pub quotes_in_thread: bool,
    pub media: Vec<MediaAttachmentOutcome>,
    /// Only when MDK itself recorded the change of the group, never what a member says.
    pub group_system: Option<GroupSystemEvent>,
    pub edit: Option<TimelineEditSummary>,
    pub deleted: bool,
    pub deletion_source: DeletionSource,
    pub deleted_by_message_id_hex: Option<String>,
    /// Why the message did not reach the group. It stays as a tombstone.
    pub invalidation_status: Option<String>,
    /// A failed message that someone reacted to, so it arrived: show it as delivered.
    pub recipient_confirmed: bool,
    pub imported_from: Option<HistoryImportSource>,
    /// The whole source. `importedFrom` is absent for a backup.
    pub history_import_provenance: Option<HistoryImportProvenance>,
}
redact!(TimelineMessageRecord);

fn native_sticker(kind: u64, tags: &[Vec<String>], deleted: bool) -> Option<app::AppStickerRef> {
    if deleted {
        None
    } else {
        app::sticker_ref_from_tags(kind, tags)
    }
}

/// The sticker a row shows. A deleted row keeps its tags and shows none of them.
pub(super) fn sticker(row: &app::TimelineMessageRecord) -> Option<app::AppStickerRef> {
    native_sticker(row.kind, &row.tags, row.deleted)
}

fn presented_sticker(value: app::AppStickerRef) -> StickerRef {
    StickerRef {
        pack_coordinate: value.pack_coordinate,
        shortcode: value.shortcode,
        plaintext_sha256: value.plaintext_sha256,
    }
}

/// The tags a window shows. What MDK reads from the others is in the row's fields.
pub(super) fn custom_tags(row: &app::TimelineMessageRecord) -> Cow<'_, [Vec<String>]> {
    if row.deleted {
        return Cow::Borrowed(&[]);
    }
    if !app::is_reserved_app_event_kind(row.kind) {
        return Cow::Borrowed(&row.tags);
    }
    if row.kind != MARMOT_APP_EVENT_KIND_CHAT {
        return Cow::Borrowed(&[]);
    }
    Cow::Owned(
        row.tags
            .iter()
            .filter(|tag| tag.len() >= 3 && tag[0] == "emoji")
            .cloned()
            .collect(),
    )
}

/// It names what it answers in a `q` tag.
fn quotes(row: &app::TimelineMessageRecord) -> bool {
    let quoted = row
        .tags
        .iter()
        .find(|tag| tag.len() >= 2 && tag[0] == "q")
        .map(|tag| tag[1].as_str());
    quoted.is_some() && quoted == row.reply_to_message_id_hex.as_deref()
}

/// `trusted`: MDK recorded the row's change of the group itself. `own`: the account that reads it.
pub(super) fn presented(
    row: &app::TimelineMessageRecord,
    trusted: bool,
    body: MessageBody,
    sticker: Option<app::AppStickerRef>,
    own: Option<&str>,
) -> TimelineMessageRecord {
    let mut record = TimelineMessageRecord {
        actions: MessageActions::default(),
        content: content(&Row::of(row, body.parsed)),
        text_runs: None,
        emoji_pictures: Vec::new(),
        mine: is_mine(&row.direction, &row.sender, own),
        delivery: delivery(row, own),
        client_token: row.client_token.clone(),
        has_reports: row.has_reports,
        poll: row.poll.clone().map(Into::into),
        message_id_hex: row.message_id_hex.clone(),
        source_message_id_hex: row.source_message_id_hex.clone(),
        source_epoch: row.source_epoch.map(U64Text),
        retention_seconds: row.retention_seconds,
        retention_expires_at: row.retention_expires_at,
        direction: row.direction.clone(),
        group_id_hex: row.group_id_hex.clone(),
        sender: row.sender.clone(),
        plaintext: row.plaintext.clone(),
        body,
        kind: row.kind,
        tags: message_tags(custom_tags(row).into_owned()),
        sticker: sticker.map(presented_sticker),
        timeline_at: row.timeline_at,
        received_at: row.received_at,
        reply_to_message_id_hex: row.reply_to_message_id_hex.clone(),
        reply_preview: row.reply_preview.clone().map(Into::into),
        thread: row.thread.clone().map(Into::into),
        quotes_in_thread: row.thread.is_some() && quotes(row),
        media: timeline_media_outcomes(row.media.as_ref(), row.source_epoch),
        group_system: row.group_system.clone().filter(|_| trusted).map(Into::into),
        edit: row.edit.clone().map(Into::into),
        deleted: row.deleted,
        deletion_source: row.deletion_source.into(),
        deleted_by_message_id_hex: row.deleted_by_message_id_hex.clone(),
        invalidation_status: row.invalidation_status.clone(),
        recipient_confirmed: row.recipient_confirmed,
        imported_from: row.imported_from.clone().map(Into::into),
        history_import_provenance: row.history_import_provenance.clone().map(Into::into),
    };
    let found = pictures(&record.tags, &record.media);
    if !record.deleted {
        record.text_runs = runs(&record.plaintext, &found);
    }
    record.emoji_pictures = found.into_iter().map(|(_, index)| index).collect();
    record.actions = actions_of(&record);
    record
}

/// A row outside a window, as `own` reads it. Nothing vouches for what it says of the group's changes, as a window's page
/// does.
pub fn timeline_record(
    row: &app::TimelineMessageRecord,
    own: Option<&str>,
) -> TimelineMessageRecord {
    let body = message_body(row.kind, &row.tags, &row.plaintext);
    presented(row, false, body, sticker(row), own)
}

#[cfg(test)]
#[path = "timeline_tests.rs"]
pub mod tests;
