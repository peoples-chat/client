// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/TimelineStore.swift (the optimistic rows),
// ComposerModel.swift (the pending media bubble that `stage` parks: `mediaProjections.setPending`) and
// MediaFileUpload.swift (MediaUploadProgressStore: the upload's progress four times a second)
//! The media messages on their way (`media/write/outbox.rs`) as rows of their chat's window, at its end, until MDK's own
//! row with their token is there. Each is a row of MDK's as it will be once it was admitted, and is converted as one; what
//! only a message on its way has, its attachments as they will be sent and how far its upload is, comes beside it.

use std::{
    collections::{BTreeMap, HashSet},
    sync::Arc,
    time::Duration,
};

use marmot_app::{self as app, conversation_presentation as presentation};
use serde::Serialize;
use specta::Type;
use tokio::sync::{broadcast, broadcast::error::RecvError, watch};
use unicode_segmentation::UnicodeSegmentation;

use super::media::{
    EncryptedMediaVersion, MediaAttachmentOutcome, MediaAttachmentReference, Nature,
};
use crate::{
    ipc::{U64Text, redact},
    media::write::outbox::{OutgoingAttachment, OutgoingMedia, OutgoingMediaState},
};

/// How often a window reads the uploads of its messages on their way, as White Noise's progress store does.
const PROGRESS_EVERY: Duration = Duration::from_millis(250);

/// Characters of a text as a reader counts them (White Noise's `ContentSanitizer.maxMessageLength`). A longer one is
/// refused with `MessageTooLong`, never shortened.
pub const MAX_MESSAGE_LENGTH: usize = 8_000;
/// The same, as the page is told it (`limits`) and `MessageTooLong` says it.
pub const MAX_MESSAGE_LENGTH_U32: u32 = 8_000;

/// Whether a text is short enough to be sent.
pub fn admits_text(text: &str) -> bool {
    // No character is shorter than one byte.
    text.len() <= MAX_MESSAGE_LENGTH || text.graphemes(true).count() <= MAX_MESSAGE_LENGTH
}

/// The row id of a message on its way: no message of MDK's has it.
pub fn row_id(outgoing_id: &str) -> String {
    format!("outgoing:{outgoing_id}")
}

/// What a row of a message on its way has beside its record.
#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OutgoingRow {
    /// The outbox's name of it: `retryOutgoingMedia`, `discardOutgoingMedia` and `readOutgoingMedia` take it.
    pub id: String,
    /// As they will be sent, in their order.
    pub attachments: Vec<OutgoingAttachment>,
    /// Its attachments are still being copied out of the draft: none of them can be read yet.
    pub handing_over: bool,
    /// How far its upload is, in thousandths. Null when MDK does not say, as for an upload of several attachments.
    pub progress: Option<u16>,
}
redact!(OutgoingRow);

impl OutgoingRow {
    /// The attachments as its record lists them: what the draft said of each, and nowhere to read it from yet. Its
    /// bubble reads them from the outbox by `id` (`readOutgoingMedia`).
    pub fn media(&self) -> Vec<MediaAttachmentOutcome> {
        (0u32..)
            .zip(&self.attachments)
            .map(|(attachment_index, attachment)| {
                let Nature {
                    kind,
                    is_gif,
                    extension,
                    document_format,
                } = Nature::of(&attachment.media_type, &attachment.file_name);
                MediaAttachmentOutcome::Accepted {
                    attachment_index,
                    reference: Box::new(MediaAttachmentReference {
                        locators: Vec::new(),
                        ciphertext_sha256: String::new(),
                        plaintext_sha256: String::new(),
                        nonce_hex: String::new(),
                        file_name: attachment.file_name.clone(),
                        media_type: attachment.media_type.clone(),
                        version: EncryptedMediaVersion::V2,
                        source_epoch: U64Text(0),
                        source_epoch_identity: None,
                        dim: attachment.dim.clone(),
                        thumbhash: attachment.thumbhash.clone(),
                        kind,
                        is_gif,
                        extension,
                        document_format,
                    }),
                }
            })
            .collect()
    }
}

/// The messages on their way a window showed, by their outbox id, until it has MDK's row with their token. A window
/// shows one that is sending or failed; one that was sent only while it is here, as MDK's row comes a moment after the
/// outbox says sent. So a sent one whose row is gone (discarded, deleted for the account, expired), or further back than
/// the page, or sent before the window opened, is not shown.
#[derive(Default)]
pub struct Awaiting(HashSet<String>);

impl Awaiting {
    /// The indexes in `outgoing` of those the window shows. `claimed` are the tokens of MDK's rows of the page; `at_end`
    /// says whether the page reaches the newest message, without which none is shown.
    pub fn shown(
        &mut self,
        outgoing: &[Outgoing],
        claimed: &HashSet<&str>,
        at_end: bool,
    ) -> Vec<usize> {
        self.0
            .retain(|id| outgoing.iter().any(|item| &item.media.id == id));
        let mut shown = Vec::new();
        for (index, item) in outgoing.iter().enumerate() {
            let media = &item.media;
            if claimed.contains(media.client_token.as_str()) {
                self.0.remove(&media.id);
                continue;
            }
            if !at_end {
                continue;
            }
            if media.state != OutgoingMediaState::Sent {
                self.0.insert(media.id.clone());
            }
            if self.0.contains(&media.id) {
                shown.push(index);
            }
        }
        shown
    }
}

/// A message on its way, and how far its upload is (0 to 1), as a window lays it over MDK's rows.
#[derive(Clone)]
pub struct Outgoing {
    pub media: OutgoingMedia,
    pub progress: Option<f64>,
}

impl Outgoing {
    /// Its files are being uploaded, or wait for the chat's messages before it.
    pub fn uploading(&self) -> bool {
        self.media.state == OutgoingMediaState::Sending && !self.media.handing_over
    }

    pub fn row(&self) -> OutgoingRow {
        let uploading = self.uploading();
        OutgoingRow {
            id: self.media.id.clone(),
            attachments: self.media.attachments.clone(),
            handing_over: self.media.handing_over,
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            progress: self
                .progress
                .filter(|_| uploading)
                .map(|fraction| (fraction.clamp(0.0, 1.0) * 1000.0).round() as u16),
        }
    }

    /// The row as MDK's will be: the account's text (kind 9), at the Send, that left nothing yet. One that failed did not
    /// leave this device. `target` is the row it answers, when the window has it.
    pub fn record(
        &self,
        own: &str,
        target: Option<&app::TimelineMessageRecord>,
    ) -> Option<app::TimelineMessageRecord> {
        let media = &self.media;
        let failed = matches!(media.state, OutgoingMediaState::Failed { .. });
        let mut record: app::TimelineMessageRecord = serde_json::from_value(serde_json::json!({
            "client_token": media.client_token,
            "message_id_hex": row_id(&media.id),
            "direction": "sent",
            "group_id_hex": media.group_id_hex,
            "sender": own,
            "plaintext": media.text,
            "kind": cgka_traits::app_event::MARMOT_APP_EVENT_KIND_CHAT,
            "tags": [],
            "timeline_at": media.sent_at,
            "received_at": media.sent_at,
            "reply_to_message_id_hex": media.reply_to_message_id_hex,
            "invalidation_status": failed.then_some("local_publish_failed"),
            "reactions": { "by_emoji": {}, "user_reactions": [] },
            "deleted": false,
        }))
        .inspect_err(|error| log::warn!("a message on its way has no row: {error}"))
        .ok()?;
        record.reply_preview = target.map(|target| app::TimelineReplyPreview {
            message_id_hex: target.message_id_hex.clone(),
            reply_to_message_id_hex: target.reply_to_message_id_hex.clone(),
            sender: target.sender.clone(),
            plaintext: target.plaintext.clone(),
            kind: target.kind,
            tags: target.tags.clone(),
            source_epoch: target.source_epoch,
            retention_seconds: target.retention_seconds,
            retention_expires_at: target.retention_expires_at,
            media: target.media.clone(),
            deleted: target.deleted,
            deletion_source: target.deletion_source,
            invalidation_status: target.invalidation_status.clone(),
            thread: target.thread.clone(),
        });
        Some(record)
    }

    /// What it refers to: the account, and the author of what it answers, when the window knows them.
    pub fn references(
        &self,
        own: &str,
        target: Option<&app::TimelineMessageRecord>,
        identities: &BTreeMap<String, presentation::ConversationIdentity>,
    ) -> presentation::ConversationMessageReferences {
        let known = |id: &str| identities.contains_key(id).then(|| id.to_owned());
        presentation::ConversationMessageReferences {
            message_id_hex: row_id(&self.media.id),
            sender: known(own),
            reply_author: target.and_then(|target| known(&target.sender)),
            mentions: Vec::new(),
            mentions_truncated: false,
            mentions_viewer: false,
            reply_mentions: Vec::new(),
            reply_mentions_truncated: false,
            system: None,
            reactions: presentation::ConversationReactions {
                total_count: 0,
                total_kinds: 0,
                items: Vec::new(),
                omitted_kinds: 0,
            },
        }
    }
}

/// Whether a window shows a message whose upload is under way: then it reads them again every 250 ms.
#[derive(Clone)]
pub struct Uploading(Arc<watch::Sender<bool>>);

impl Default for Uploading {
    fn default() -> Self {
        Self(Arc::new(watch::Sender::new(false)))
    }
}

impl Uploading {
    pub fn set(&self, uploading: bool) {
        self.0.send_if_modified(|was| {
            let changed = *was != uploading;
            *was = uploading;
            changed
        });
    }

    /// What a window's source waits for: a change of the chat's messages on their way, from `changes`, or, while one is
    /// uploaded, the time to read how far it is.
    pub fn follow(&self, changes: broadcast::Receiver<String>, chat: String) -> OutgoingChanges {
        OutgoingChanges {
            changes: Some(changes),
            chat: chat.to_ascii_lowercase(),
            uploading: self.0.subscribe(),
        }
    }
}

pub struct OutgoingChanges {
    changes: Option<broadcast::Receiver<String>>,
    chat: String,
    uploading: watch::Receiver<bool>,
}

impl OutgoingChanges {
    /// Once the window is to be converted again. Cancel-safe.
    pub async fn changed(&mut self) {
        let Self {
            changes,
            chat,
            uploading,
        } = self;
        loop {
            let reading = *uploading.borrow_and_update();
            tokio::select! {
                change = next_change(changes) => match change {
                    Ok(changed) if changed == *chat => return,
                    Ok(_) => {}
                    // Some were missed: one of them may have been for this chat.
                    Err(RecvError::Lagged(_)) => return,
                    Err(RecvError::Closed) => *changes = None,
                },
                () = tokio::time::sleep(PROGRESS_EVERY), if reading => return,
                changed = uploading.changed() => {
                    // The window's conversion keeps the sender: it ends with the window.
                    if changed.is_err() {
                        std::future::pending::<()>().await;
                    }
                }
            }
        }
    }
}

async fn next_change(
    changes: &mut Option<broadcast::Receiver<String>>,
) -> Result<String, RecvError> {
    match changes {
        Some(changes) => changes.recv().await,
        None => std::future::pending().await,
    }
}

#[cfg(test)]
#[path = "outgoing_tests.rs"]
mod tests;
