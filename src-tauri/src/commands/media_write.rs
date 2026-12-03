// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/media.rs (upload_message_draft_attachments),
// conversation_window.rs (stage_message_draft_attachment_file, read_message_draft_attachment) and local_submissions.rs
// (send_message_draft_with_client_token with uploads), and whitenoise-ios/whitenoise-ios/Conversation/MediaFileUpload.swift
//! Attachments: uploads. An attachment goes into the draft first, from a file or from bytes, made ready as White Noise iOS
//! makes it; the draft's attachments are uploaded when the user sends, and the draft is sent with them. Every command names
//! the scope it is for. See docs/uploads.md.

use tauri::{AppHandle, Manager, State};

use super::messages::for_user;
use crate::{
    error::CommandError,
    ipc::U64Text,
    media::write::{
        DraftAttachmentRequest, DraftAttachmentStaging, DraftAttachmentUpload, MediaUploadLimits,
        TransferProgress,
        chosen::{ChooseOutcome, ChooserKind, ChosenFiles, allowed_extensions},
        flow, limits,
        prepare::StagingDirectory,
    },
    messages::LocalSendAcceptance,
    plugins::share::PickedFiles,
    runtime::{AppRuntime, OpenRuntime},
    scope::SessionState,
    subscriptions::OpenError,
};

/// Where prepared copies wait for MDK, as White Noise's `WhiteNoiseMediaUploads`.
const STAGING_DIRECTORY: &str = "MediaUploads";

/// What the screens refuse before reading a file: sizes and counts.
#[tauri::command]
#[specta::specta]
pub fn media_upload_limits() -> MediaUploadLimits {
    limits::LIMITS
}

/// Prepares an attachment and adds it to the draft with this revision, after its others. A file comes by the handle the
/// picker or the open panel gave (`pickMedia`, `takeIncomingShare`, `chooseAttachmentFiles`), never by a path. A picture is
/// made smaller and
/// loses its metadata; sound gets its waveform. Answers with the draft's new revision, or why nothing was added.
/// `transferId` is a name of its own, to follow and cancel the copy.
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)] // the state is Tauri's
pub async fn stage_draft_attachment(
    scope_id: U64Text,
    revision: U64Text,
    request: DraftAttachmentRequest,
    transfer_id: String,
    app: AppHandle,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    picked: State<'_, PickedFiles>,
) -> Result<DraftAttachmentStaging, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let revision = scope.drafts().get(revision)?;
    let open = OpenRuntime::clone(&lease);
    // A copy can take long, and MDK ends it by itself when the runtime closes: it does not keep suspension waiting.
    drop(lease);
    let directory = app
        .path()
        .app_cache_dir()
        .map(|dir| dir.join(STAGING_DIRECTORY))
        .unwrap_or_else(|_| std::env::temp_dir().join(STAGING_DIRECTORY));
    let staging = StagingDirectory(directory);
    let chosen = app.state::<ChosenFiles>();
    flow::stage(
        scope,
        open,
        staging,
        &picked,
        &chosen,
        revision,
        request,
        transfer_id,
    )
    .await
}

/// Uploads the draft's attachments `attachmentIds` names, in that order, when the user sends. The answer names the upload:
/// send it with `sendMessageDraftWithUploads` and the same revision. `transferId` follows and cancels it.
#[tauri::command]
#[specta::specta]
pub async fn upload_draft_attachments(
    scope_id: U64Text,
    revision: U64Text,
    attachment_ids: Vec<String>,
    transfer_id: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<DraftAttachmentUpload, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let revision = scope.drafts().get(revision)?;
    let open = OpenRuntime::clone(&lease);
    drop(lease);
    flow::upload(scope, open, revision, attachment_ids, transfer_id).await
}

/// Sends the draft with its uploaded attachments and clears it, as `sendMessageDraftWithClientToken` does without them.
#[tauri::command]
#[specta::specta]
pub async fn send_message_draft_with_uploads(
    scope_id: U64Text,
    revision: U64Text,
    upload_id: U64Text,
    client_token: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<LocalSendAcceptance, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let revision = scope.drafts().get(revision)?;
    flow::send(
        scope,
        OpenRuntime::clone(&lease),
        revision,
        upload_id,
        client_token,
    )
    .await
}

/// Forgets an upload that will not be sent, as when the draft changed. One that is not known is no error.
#[tauri::command]
#[specta::specta]
pub async fn release_draft_upload(
    scope_id: U64Text,
    upload_id: U64Text,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let scope = session.scope(scope_id.into())?;
    scope.attachments().uploads.forget(upload_id.0);
    Ok(())
}

/// How far a copy or an upload is. Null when none of that name is under way.
#[tauri::command]
#[specta::specta]
pub async fn draft_transfer_progress(
    scope_id: U64Text,
    transfer_id: String,
    session: State<'_, SessionState>,
) -> Result<Option<TransferProgress>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    Ok(scope.attachments().uploads.progress(&transfer_id))
}

/// Cancels a copy or an upload: it answers `cancelled`. One that is not under way is no error. Once MDK stores the message,
/// a send can no longer be cancelled.
#[tauri::command]
#[specta::specta]
pub async fn cancel_draft_transfer(
    scope_id: U64Text,
    transfer_id: String,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let scope = session.scope(scope_id.into())?;
    scope.attachments().uploads.cancel(&transfer_id);
    Ok(())
}

/// Up to `limit` bytes (1 MiB at most) of an attachment of the draft, from `offset`, as base64: for its preview in the
/// composer. Null when the draft has no such attachment; empty at the end. A changed draft is a conflict.
#[tauri::command]
#[specta::specta]
pub async fn read_draft_attachment(
    scope_id: U64Text,
    revision: U64Text,
    attachment_id: String,
    offset: U64Text,
    limit: u32,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Option<String>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let revision = scope.drafts().get(revision)?;
    let lease = runtime.lease()?;
    let open = OpenRuntime::clone(&lease);
    drop(lease);
    flow::read(&scope, open, revision, attachment_id, offset.0, limit).await
}

/// The computer's open panel for the + menu's Photos and Videos or Files: several files, filtered as White Noise filters
/// them. Each is answered with a handle for `stageDraftAttachment` (source `chosen`); the page never names their paths.
/// `filterName` is what Windows and Linux show for the filter. A phone answers `unsupported`.
#[tauri::command]
#[specta::specta]
pub async fn choose_attachment_files(
    kind: ChooserKind,
    filter_name: String,
    app: AppHandle,
    chosen: State<'_, ChosenFiles>,
) -> Result<ChooseOutcome, CommandError> {
    #[cfg(desktop)]
    {
        let Some(paths) =
            crate::desktop::choose_attachments(&app, filter_name, allowed_extensions(kind)).await
        else {
            return Ok(ChooseOutcome::Failed);
        };
        let (files, failed) = chosen.keep(paths);
        Ok(ChooseOutcome::Chosen { files, failed })
    }
    #[cfg(not(desktop))]
    {
        let _ = (kind, filter_name, app, chosen, allowed_extensions);
        Ok(ChooseOutcome::Unsupported)
    }
}

/// Forgets a chosen file the draft will not take. The file stays where it is. False when the handle names nothing.
#[tauri::command]
#[specta::specta]
pub fn release_chosen_file(handle: String, chosen: State<'_, ChosenFiles>) -> bool {
    chosen.release(&handle)
}

area_commands!($ media_write [
    media_upload_limits,
    choose_attachment_files,
    release_chosen_file,
    stage_draft_attachment,
    upload_draft_attachments,
    send_message_draft_with_uploads,
    release_draft_upload,
    draft_transfer_progress,
    cancel_draft_transfer,
    read_draft_attachment,
]);
