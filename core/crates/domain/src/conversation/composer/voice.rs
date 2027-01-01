// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (beginVoicePress,
// endVoicePress, addVoiceRecording, appendMediaDraft), ComposerBar.swift (ComposerDictationPresentation.sendsOnFinish),
// MessageMediaAttachment.swift (MediaDraftProcessor.preparedVoiceAttachment, draftsKept) and whitenoise-mac/whitenoise-mac/
// Core/WorkspaceState+Media.swift (toggleVoiceRecording, finishVoiceRecording)
//! A recording becomes the draft's voice note: it takes the place of an earlier sound and of the text, and the hold that
//! ended it sends it when nothing else changed the composer since the hold began.

use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use specta::Type;

use super::{
    Composer, Drafts, Inner,
    attach::{is_audio, new_id, new_uuid},
};
use crate::{
    ipc::redact,
    media::write::{
        DraftAttachmentRequest, DraftAttachmentStaging,
        prepare::{AttachmentRefusal, AttachmentSource},
        quality::MediaQuality,
        waveform,
    },
    subscriptions::OpenError,
};

/// A recording the page made.
#[derive(Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VoiceRecording {
    /// Its bytes, from the web view.
    pub source: AttachmentSource,
    /// What the recorder says it made, as `audio/mp4`.
    pub media_type: String,
    pub duration_seconds: f64,
    /// The levels the recorder measured as it went, between 0 and 1: the waveform is made from them (`waveform::from_levels`).
    pub levels: Vec<f64>,
}
redact!(VoiceRecording);

/// How a recording went into the draft.
#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum VoiceOutcome {
    /// In the draft by this name. `sends`: the hold that ended it sends it now, as Send would.
    Added {
        attachment_id: String,
        sends: bool,
    },
    /// The message has as many attachments as it may, the voice note it replaces left out.
    LimitReached {
        max_count: u32,
    },
    Refused {
        refusal: AttachmentRefusal,
    },
    Cancelled,
}
redact!(VoiceOutcome);

/// What the composer had when a hold began: its text, its attachments and what it answers.
#[derive(Clone, PartialEq)]
pub(super) struct Snapshot {
    text: String,
    attachments: Vec<String>,
    reply_to: Option<String>,
}

impl Inner {
    fn snapshot(&self) -> Snapshot {
        Snapshot {
            text: self.shown.text.clone(),
            attachments: self
                .attachments
                .iter()
                .map(|attachment| attachment.id.clone())
                .collect(),
            reply_to: self.reply_to.clone(),
        }
    }
}

/// "voice-<seconds>.m4a", as the recorder names its file.
pub fn voice_file_name(media_type: &str, seconds: u64) -> String {
    let subtype = media_type
        .split(';')
        .next()
        .and_then(|essence| essence.split('/').nth(1))
        .unwrap_or("")
        .trim();
    let extension = match subtype {
        "" | "mp4" | "x-m4a" | "aac" => "m4a",
        other => other,
    };
    format!("voice-{seconds}.{extension}")
}

fn seconds_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

impl<D: Drafts> Composer<D> {
    /// A hold on the microphone began: what the composer has now decides whether its recording is sent at once.
    pub fn hold_began(&self) {
        let mut inner = self.lock();
        inner.hold = Some(inner.snapshot());
    }

    /// Puts a recording in the draft in place of its text and of an earlier sound. `sends_when_ready`: the hold ended it,
    /// and it is sent when nothing else changed the composer since the hold began, unless a message is being edited.
    pub async fn add_voice(
        &self,
        recording: VoiceRecording,
        sends_when_ready: bool,
        editing: bool,
        quality: MediaQuality,
    ) -> Result<VoiceOutcome, OpenError> {
        let sends = {
            let mut inner = self.lock();
            let at_hold_start = inner.hold.take();
            let kept = inner
                .attachments
                .iter()
                .filter(|attachment| !is_audio(attachment))
                .count();
            if kept >= inner.most as usize {
                return Ok(VoiceOutcome::LimitReached {
                    max_count: inner.most,
                });
            }
            let sends = sends_when_ready
                && !editing
                && at_hold_start.is_some_and(|at| at == inner.snapshot());
            if inner.shown.text.is_empty() {
                self.publish(&inner);
            } else {
                // A voice note goes alone: the text goes.
                inner.shown = Default::default();
                inner.text_revision += 1;
                self.edited(&mut inner);
            }
            sends
        };
        let (lease, current) = self.begin_change().await?;
        let attachment_id = new_uuid();
        let staged = async {
            let draft = self.cleared_for_audio(current).await?;
            let request = DraftAttachmentRequest {
                attachment_id: attachment_id.clone(),
                source: recording.source,
                file_name: Some(voice_file_name(&recording.media_type, seconds_now())),
                media_type: Some(recording.media_type),
                quality,
                voice: true,
                duration_seconds: Some(recording.duration_seconds),
                waveform_samples: waveform::from_levels(&recording.levels),
            };
            self.drafts.stage(draft.revision, request, new_id()).await
        }
        .await;
        if let Ok(DraftAttachmentStaging::Staged { draft }) = &staged {
            let mut inner = self.lock();
            inner.adopt(draft);
            self.publish(&inner);
        }
        self.end_change(lease).await;
        Ok(match staged? {
            DraftAttachmentStaging::Staged { .. } => VoiceOutcome::Added {
                attachment_id,
                sends,
            },
            DraftAttachmentStaging::Refused { refusal } => VoiceOutcome::Refused { refusal },
            DraftAttachmentStaging::Cancelled => VoiceOutcome::Cancelled,
        })
    }
}
