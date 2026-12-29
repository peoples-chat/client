// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Conversation/MediaFileUpload.swift (MediaFileUploadRunner,
// MediaUploadSourceFiles), MessageMediaAttachment.swift (MessageDraftAttachmentInputs) and White Noise's MDK v0.19.0:
// crates/marmot-uniffi/src/commands/media.rs (upload_message_draft_attachments) and conversation_window.rs
// (stage_message_draft_attachment_file, read_message_draft_attachment)
//! The way of an attachment: into the draft, to the media servers, and out with the draft.

use std::{path::PathBuf, sync::Arc};

use base64::{Engine, engine::general_purpose::STANDARD};
use marmot_app::{self as app, AppError, MessageDraftAttachmentFileRequest};
use serde::{Deserialize, Serialize};
use specta::Type;

use super::{
    chosen::{self, ChosenFiles},
    kinds::MediaAttachmentKind,
    limits::{self, MAX_DRAFT_ATTACHMENT_BYTES, MAX_FILE_MEDIA_CIPHERTEXT_BYTES},
    prepare::{
        self, AttachmentRefusal, AttachmentSource, Described, PreparedBytes, Source, StagedFile,
        StagingDirectory,
    },
    quality::MediaQuality,
    shrink::{self, ShrinkOutcome, VideoShrinker},
    uploads::Phase,
};
use crate::{
    conversation::SelectedMessageDraft,
    error::CommandError,
    ids::group_id_from_hex,
    ipc::{U64Text, redact},
    runtime::OpenRuntime,
    scope::AccountScope,
    subscriptions::OpenError,
};

/// An attachment to add to a draft.
#[derive(Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DraftAttachmentRequest {
    /// New in the draft: a UUID, as White Noise makes them.
    pub attachment_id: String,
    pub source: AttachmentSource,
    /// The picked file's name, or none.
    pub file_name: Option<String>,
    /// What the system says the file is, or none: then its name says it.
    pub media_type: Option<String>,
    #[serde(default)]
    pub quality: MediaQuality,
    /// A recording of the recorder.
    #[serde(default)]
    pub voice: bool,
    /// Of sound: its length, and its levels as the recorder or a decoder measured them. They are made 36 heights.
    pub duration_seconds: Option<f64>,
    #[serde(default)]
    pub waveform_samples: Vec<f64>,
}
redact!(DraftAttachmentRequest);

#[derive(Clone, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum DraftAttachmentStaging {
    /// It is in the draft, after the others: save with this revision from now on.
    Staged {
        draft: SelectedMessageDraft,
    },
    /// Nothing was added.
    Refused {
        refusal: AttachmentRefusal,
    },
    Cancelled,
}
redact!(DraftAttachmentStaging);

/// What a draft's attachments became on the media servers. The references stay in Rust, under `uploadId`.
#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UploadedAttachment {
    pub file_name: String,
    pub media_type: String,
    pub dim: Option<String>,
    pub thumbhash: Option<String>,
    #[specta(type = u32)]
    pub encrypted_size_bytes: u64,
}
redact!(UploadedAttachment);

#[derive(Clone, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum DraftAttachmentUpload {
    /// In the order they were named. Send them with `sendMessageDraftWithUploads` and the same revision.
    #[serde(rename_all = "camelCase")]
    Uploaded {
        upload_id: U64Text,
        attachments: Vec<UploadedAttachment>,
    },
    Refused {
        refusal: AttachmentRefusal,
    },
    Cancelled,
}
redact!(DraftAttachmentUpload);

/// Seconds since 1970, for the names of what has none.
fn now_seconds() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |time| time.as_secs())
}

/// The sizes of a draft's attachments, all or those named.
async fn draft_sizes(
    open: &OpenRuntime,
    account: &str,
    group_id_hex: &str,
    named: Option<&[String]>,
) -> Result<Vec<u64>, OpenError> {
    let (open, account, group) = (open.clone(), account.to_owned(), group_id_hex.to_owned());
    let named = named.map(<[String]>::to_vec);
    let selected =
        tokio::task::spawn_blocking(move || open.app.selected_message_draft(&account, &group))
            .await
            .map_err(|_| stopped())??;
    let attachments = selected
        .draft
        .map(|draft| draft.media_attachments)
        .unwrap_or_default();
    Ok(match named {
        None => attachments
            .iter()
            .map(|attachment| attachment.plaintext_size)
            .collect(),
        Some(ids) => ids
            .iter()
            .filter_map(|id| attachments.iter().find(|attachment| attachment.id == *id))
            .map(|attachment| attachment.plaintext_size)
            .collect(),
    })
}

fn stopped() -> CommandError {
    CommandError::Runtime {
        details: "an attachment call stopped".to_owned(),
    }
}

/// Prepares an attachment and adds it to the draft `revision` names. `transfer_id` follows and cancels it. A file comes from
/// `picked` (where the picker keeps the copy a handle names) or `chosen`, by the handle the back end gave (a chosen one is taken back first, whatever comes of it); no other
/// file is read. A video from a file goes through `shrinker` first where there is one (Android, a Mac, an iPhone).
#[allow(clippy::too_many_arguments)]
pub(crate) async fn stage(
    scope: Arc<AccountScope>,
    open: OpenRuntime,
    staging: StagingDirectory,
    picked: &(dyn Fn(&str) -> Option<PathBuf> + Sync),
    chosen: &ChosenFiles,
    shrinker: Option<&dyn VideoShrinker>,
    revision: app::MessageDraftRevision,
    request: DraftAttachmentRequest,
    transfer_id: String,
) -> Result<DraftAttachmentStaging, OpenError> {
    let refused = |refusal| Ok(DraftAttachmentStaging::Refused { refusal });
    let picked_path = match &request.source {
        AttachmentSource::Picked { handle } => match picked(handle) {
            Some(path) => Some(path),
            None => return refused(AttachmentRefusal::SourceUnavailable),
        },
        AttachmentSource::Chosen { handle } => match chosen::resolved(handle, chosen) {
            Ok(path) => Some(path),
            Err(refusal) => return refused(refusal),
        },
        AttachmentSource::Bytes { .. } => None,
    };
    let uploads = scope.attachments().uploads.clone();
    uploads.bind(&scope);
    let job = transfer_id.clone();
    let transfer = uploads.start(transfer_id, Phase::Copy, Vec::new())?;
    let account = scope.account().account_ref.clone();

    let bytes = match &request.source {
        AttachmentSource::Bytes { base64 } => {
            if base64.len() as u64 / 4 * 3 > MAX_DRAFT_ATTACHMENT_BYTES + 3 {
                return refused(AttachmentRefusal::AttachmentTooLarge);
            }
            match STANDARD.decode(base64) {
                Ok(bytes) if bytes.len() as u64 <= MAX_DRAFT_ATTACHMENT_BYTES => Some(bytes),
                Ok(_) => return refused(AttachmentRefusal::AttachmentTooLarge),
                Err(_) => return refused(AttachmentRefusal::SourceUnavailable),
            }
        }
        AttachmentSource::Picked { .. } | AttachmentSource::Chosen { .. } => None,
    };
    let existing = draft_sizes(&open, &account, revision.group_id_hex(), None).await?;

    // A picked or shared video, or one of a computer's open panel, is made smaller first (Android #1085, Mac and iPhone
    // #1084); the limits below apply to what comes of it. Bytes from the web view (a drop, a paste) are not.
    let (mut file_name, mut media_type) = (request.file_name.clone(), request.media_type.clone());
    let mut encoded: Option<StagedFile> = None;
    let given_type = media_type
        .as_deref()
        .filter(|value| !value.trim().is_empty());
    if let (Some(shrinker), Some(source)) = (shrinker, &picked_path)
        && !request.voice
        && MediaAttachmentKind::of_source(given_type, file_name.as_deref())
            == MediaAttachmentKind::Video
    {
        let target = match staging.reserve("mp4") {
            Ok(target) => target,
            Err(refusal) => return refused(refusal),
        };
        let progress = transfer.encode_reporter();
        let outcome = shrink::run(shrinker, &job, source, target.path(), progress, || {
            transfer.was_cancelled()
        })
        .await;
        match outcome {
            ShrinkOutcome::Shrunk => {
                file_name = Some(
                    shrink::encoded_file_name(file_name.as_deref())
                        .unwrap_or_else(|| "video.mp4".to_owned()),
                );
                media_type = Some("video/mp4".to_owned());
                encoded = Some(target);
            }
            // Small already, or the encoder could not read it: it goes as it is, and the limits decide.
            ShrinkOutcome::Kept | ShrinkOutcome::Failed => transfer.clear_encode(),
            ShrinkOutcome::Cancelled => return Ok(DraftAttachmentStaging::Cancelled),
        }
    }
    let picked_path = match &encoded {
        Some(encoded) => Some(encoded.path().to_owned()),
        None => picked_path,
    };

    let described = Described {
        file_name,
        media_type,
        quality: request.quality,
        voice: request.voice,
        duration_seconds: request.duration_seconds,
        waveform_samples: request.waveform_samples.clone(),
    };
    let file = picked_path.clone();
    let (prepared, bytes) = tokio::task::spawn_blocking(move || {
        let prepared = match (&file, &bytes) {
            (Some(path), _) => prepare::prepare(Source::File(path), &described, now_seconds()),
            (None, Some(bytes)) => {
                prepare::prepare(Source::Bytes(bytes), &described, now_seconds())
            }
            (None, None) => Err(AttachmentRefusal::SourceUnavailable),
        };
        (prepared, bytes)
    })
    .await
    .map_err(|_| stopped())?;
    let prepared = match prepared {
        Ok(prepared) => prepared,
        Err(refusal) => return refused(refusal),
    };
    if !limits::fits(
        prepared.byte_count,
        &existing,
        MAX_FILE_MEDIA_CIPHERTEXT_BYTES,
    ) {
        let attachment_count = u32::try_from(existing.len() + 1).unwrap_or(u32::MAX);
        return refused(AttachmentRefusal::ExceedsTransferLimit { attachment_count });
    }
    if transfer.was_cancelled() {
        return Ok(DraftAttachmentStaging::Cancelled);
    }
    transfer.set_byte_counts(vec![prepared.byte_count]);

    // A file of ours for new bytes, removed when MDK has copied it.
    let written = match (&prepared.bytes, bytes) {
        (PreparedBytes::New(new), _) => Some(new.clone()),
        (PreparedBytes::Source, Some(bytes)) => Some(bytes),
        (PreparedBytes::Source, None) => None,
    };
    let staged = match written {
        Some(bytes) => match tokio::task::spawn_blocking(move || staging.write(&bytes)).await {
            Ok(Ok(staged)) => Some(staged),
            Ok(Err(refusal)) => return refused(refusal),
            Err(_) => return Err(stopped().into()),
        },
        None => None,
    };
    let source_path = match (&staged, picked_path) {
        (Some(staged), _) => staged.path().to_string_lossy().into_owned(),
        (None, Some(path)) => path.to_string_lossy().into_owned(),
        (None, None) => return refused(AttachmentRefusal::SourceUnavailable),
    };
    let file = MessageDraftAttachmentFileRequest {
        id: request.attachment_id,
        source_path,
        expected_size: Some(prepared.byte_count),
        file_name: prepared.file_name,
        media_type: prepared.media_type,
        dim: prepared.dim,
        thumbhash: prepared.thumbhash,
        duration_seconds: prepared.duration_seconds,
        waveform_samples: prepared.waveform_samples,
    };
    let copied = open
        .runtime
        .stage_message_draft_attachment_file(&account, revision, file, transfer.control())
        .await;
    drop(staged);
    drop(encoded);
    match copied {
        Ok(selected) => Ok(DraftAttachmentStaging::Staged {
            draft: scope.drafts().selected(selected),
        }),
        Err(_) if transfer.was_cancelled() => Ok(DraftAttachmentStaging::Cancelled),
        Err(error) => Err(error.into()),
    }
}

/// Uploads the draft attachments `attachment_ids` names, in that order, and keeps what they became for the send.
pub(crate) async fn upload(
    scope: Arc<AccountScope>,
    open: OpenRuntime,
    revision: app::MessageDraftRevision,
    attachment_ids: Vec<String>,
    transfer_id: String,
) -> Result<DraftAttachmentUpload, OpenError> {
    let uploads = scope.attachments().uploads.clone();
    uploads.bind(&scope);
    let account = scope.account().account_ref.clone();
    let group_id_hex = revision.group_id_hex().to_owned();
    let sizes = draft_sizes(&open, &account, &group_id_hex, Some(&attachment_ids)).await?;
    if limits::ciphertext_bytes(&sizes).is_none_or(|total| total > MAX_FILE_MEDIA_CIPHERTEXT_BYTES)
    {
        let attachment_count = u32::try_from(attachment_ids.len()).unwrap_or(u32::MAX);
        return Ok(DraftAttachmentUpload::Refused {
            refusal: AttachmentRefusal::ExceedsTransferLimit { attachment_count },
        });
    }
    let transfer = uploads.start(transfer_id, Phase::Upload, sizes)?;
    let uploaded = open
        .runtime
        .upload_message_draft_attachments(
            &account,
            revision,
            attachment_ids,
            None,
            transfer.control(),
        )
        .await;
    let result = match uploaded {
        Ok(result) => result,
        Err(_) if transfer.was_cancelled() => return Ok(DraftAttachmentUpload::Cancelled),
        Err(error) => return Err(media_error(error).into()),
    };
    let attachments = result
        .attachments
        .iter()
        .map(|uploaded| UploadedAttachment {
            file_name: uploaded.reference.file_name.clone(),
            media_type: uploaded.reference.media_type.clone(),
            dim: uploaded.reference.dim.clone(),
            thumbhash: uploaded.reference.thumbhash.clone(),
            encrypted_size_bytes: uploaded.encrypted_size_bytes,
        })
        .collect();
    let references = result
        .attachments
        .into_iter()
        .map(|uploaded| uploaded.reference)
        .collect();
    Ok(DraftAttachmentUpload::Uploaded {
        upload_id: U64Text(uploads.keep(group_id_hex, references)),
        attachments,
    })
}

/// Sends the draft with an upload's attachments, and clears it in the same step. The upload stays known, so the same call
/// with the same token answers as the first time after an answer that was lost; release it when it is done.
pub(crate) async fn send(
    scope: Arc<AccountScope>,
    open: OpenRuntime,
    revision: app::MessageDraftRevision,
    upload_id: U64Text,
    client_token: String,
) -> Result<crate::messages::LocalSendAcceptance, OpenError> {
    let uploads = &scope.attachments().uploads;
    let group_id_hex = revision.group_id_hex().to_owned();
    let references = uploads
        .references(upload_id.0, &group_id_hex)
        .ok_or_else(|| CommandError::InvalidMessageDraft {
            details: "the attachments' upload is not known here: upload them again".to_owned(),
        })?;
    let group = group_id_from_hex(&group_id_hex)?;
    let account = &scope.account().account_ref;
    let newest = crate::messages::newest_second(&open, account, &group_id_hex).await;
    let sent = scope
        .sends()
        .admitted(&group_id_hex, newest, || {
            open.runtime
                .submit_message_draft(account, &group, revision, references, client_token)
        })
        .await
        .map_err(media_error)?;
    Ok(sent.into())
}

/// Up to 1 MiB of a draft's attachment from `offset`, as base64. None when the draft has no such attachment; empty at
/// the end.
pub(crate) async fn read(
    scope: &AccountScope,
    open: OpenRuntime,
    revision: app::MessageDraftRevision,
    attachment_id: String,
    offset: u64,
    limit: u32,
) -> Result<Option<String>, OpenError> {
    let account = &scope.account().account_ref;
    let read = open
        .runtime
        .read_message_draft_attachment(account, revision, attachment_id, offset, limit as usize)
        .await?;
    Ok(read.map(|bytes| STANDARD.encode(bytes.as_slice())))
}

/// As White Noise's media commands: what MDK says of the payload or the encryption is `InvalidMediaReference`.
pub(crate) fn media_error(error: AppError) -> CommandError {
    match error {
        AppError::InvalidAppMessagePayload(details) | AppError::InvalidEncryptedMedia(details) => {
            CommandError::InvalidMediaReference { details }
        }
        other => other.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_mdk_says_of_the_payload_is_an_invalid_reference() {
        let mapped = media_error(AppError::InvalidEncryptedMedia(
            "media transfer cancelled".to_owned(),
        ));
        assert_eq!(
            mapped,
            CommandError::InvalidMediaReference {
                details: "media transfer cancelled".to_owned()
            }
        );
        let kept = media_error(AppError::MessageDraftRevisionConflict);
        assert_eq!(kept, CommandError::MessageDraftRevisionConflict);
    }

    #[test]
    fn requests_and_answers_show_no_content() {
        let request: DraftAttachmentRequest = serde_json::from_value(serde_json::json!({
            "attachmentId": "a",
            "source": { "type": "bytes", "base64": "UFJJVkFURQ==" },
            "fileName": "PRIVATE.txt",
            "mediaType": null,
            "durationSeconds": null,
        }))
        .expect("a request");
        assert_eq!(request.quality, MediaQuality::Standard);
        assert!(!request.voice);
        assert_eq!(format!("{request:?}"), "DraftAttachmentRequest { .. }");
        assert_eq!(format!("{:?}", request.source), "AttachmentSource { .. }");
        let refused = DraftAttachmentStaging::Refused {
            refusal: AttachmentRefusal::ExceedsTransferLimit {
                attachment_count: 2,
            },
        };
        assert_eq!(
            serde_json::to_value(&refused).expect("serialise"),
            serde_json::json!({ "type": "refused", "refusal": { "reason": "exceedsTransferLimit", "attachmentCount": 2 } })
        );
    }
}
