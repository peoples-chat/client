// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/media.rs (upload_message_draft_attachments),
// conversation_window.rs (stage_message_draft_attachment_file, read_message_draft_attachment) and local_submissions.rs
// (send_message_draft_with_client_token with uploads), and whitenoise-ios/whitenoise-ios/Conversation/MediaFileUpload.swift
//! Attachments: uploads. An attachment goes into the draft first, from a file or from bytes, made ready as White Noise iOS
//! makes it; the draft's attachments are uploaded when the user sends, and the draft is sent with them. Every command names
//! the scope it is for. See docs/uploads.md.

use std::sync::Arc;

use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Serialize;
use specta::Type;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_share::ShareExt;

use super::messages::for_user;
use crate::{
    conversation::SelectedMessageDraft,
    error::CommandError,
    ipc::{U64Text, redact},
    media::write::{
        DraftAttachmentRequest, DraftAttachmentStaging, DraftAttachmentUpload, MediaUploadLimits,
        TransferProgress,
        chosen::{ChooseOutcome, ChooserKind, ChosenFiles, allowed_extensions},
        flow, limits,
        outbox::{MdkCourier, Outbox, OutgoingMedia, OutgoingMediaChanged, send_draft},
        prepare::StagingDirectory,
        shrink::VideoShrinker,
    },
    messages::LocalSendAcceptance,
    plugins::share::{PickedFiles, PluginShrinker},
    runtime::{AppRuntime, OpenRuntime},
    scope::{AccountScope, SessionState},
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
    // Android's share plugin encodes video (#1085), and AVFoundation on a Mac and an iPhone (#1084); on Windows and Linux
    // a video goes as it was picked.
    let android = cfg!(target_os = "android").then(|| PluginShrinker(app.share()));
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    let apple = Some(crate::media::write::shrink_apple::AppleShrinker::default());
    #[cfg(not(any(target_os = "macos", target_os = "ios")))]
    let apple: Option<PluginShrinker<tauri::Wry>> = None;
    let shrinker = android
        .as_ref()
        .map(|shrinker| shrinker as &dyn VideoShrinker)
        .or(apple
            .as_ref()
            .map(|shrinker| shrinker as &dyn VideoShrinker));
    flow::stage(
        scope,
        open,
        staging,
        &|handle| picked.path(handle),
        &chosen,
        shrinker,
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

/// Where messages on their way keep their attachments, by account, until they are sent or discarded.
const OUTBOX_DIRECTORY: &str = "MediaOutbox";

/// The account's outbox, opened at its first use with what an earlier run of the app left there.
fn outbox_of(
    app: &AppHandle,
    scope: &Arc<AccountScope>,
    open: &OpenRuntime,
) -> Arc<Outbox<MdkCourier>> {
    let account_id_hex = scope.account().account_id_hex.clone();
    let (emitter, account) = (app.clone(), account_id_hex.clone());
    let notify = Arc::new(move |shown: OutgoingMedia| {
        let changed = OutgoingMediaChanged {
            account_id_hex: account.clone(),
            group_id_hex: shown.group_id_hex,
            id: shown.id,
        };
        crate::events::tell(&emitter, changed);
    });
    scope.outbox().get(
        scope,
        open,
        || {
            app.path()
                .app_data_dir()
                .map(|dir| dir.join(OUTBOX_DIRECTORY))
                .unwrap_or_else(|_| std::env::temp_dir().join(OUTBOX_DIRECTORY))
                .join(&account_id_hex)
        },
        notify,
    )
}

/// What `sendDraftMedia` did: the message on its way, and the draft without it.
#[derive(Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SentDraftMedia {
    pub outgoing: OutgoingMedia,
    pub draft: SelectedMessageDraft,
}
redact!(SentDraftMedia);

/// Sends the draft's attachments `attachmentIds` names with its text and answer, behind the screen (#1080): they are
/// copied out of the draft into the account's outbox, the draft lets go of them, its text and its answer, and the message
/// is uploaded and admitted there, after the chat's messages before it. Answers at once with the message (`outgoingId`, a
/// name of the front end's, also for `draftTransferProgress`) and the draft's new revision. `outgoingMediaChanged` tells
/// when it was sent or failed.
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)] // the state is Tauri's
pub async fn send_draft_media(
    scope_id: U64Text,
    revision: U64Text,
    attachment_ids: Vec<String>,
    outgoing_id: String,
    client_token: String,
    app: AppHandle,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<SentDraftMedia, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let revision = scope.drafts().get(revision)?;
    let open = OpenRuntime::clone(&lease);
    drop(lease);
    if client_token.is_empty() || client_token.len() > 128 {
        return Err(CommandError::Runtime {
            details: "client token must contain 1 to 128 UTF-8 bytes".to_owned(),
        }
        .into());
    }
    let outbox = outbox_of(&app, &scope, &open);
    let sent_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |time| time.as_secs());
    let (outgoing, draft) = send_draft(
        &scope,
        &open,
        &outbox,
        revision,
        attachment_ids,
        outgoing_id,
        client_token,
        sent_at,
    )
    .await?;
    Ok(SentDraftMedia { outgoing, draft })
}

/// The chat's media messages on their way: sending, failed, and those just sent, in the order they were sent in.
#[tauri::command]
#[specta::specta]
pub async fn outgoing_media(
    scope_id: U64Text,
    group_id_hex: String,
    app: AppHandle,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<OutgoingMedia>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let lease = runtime.lease()?;
    let open = OpenRuntime::clone(&lease);
    drop(lease);
    Ok(outbox_of(&app, &scope, &open).list(&group_id_hex))
}

/// Sends a failed message again from its kept attachments, with a new `clientToken`. Null when there is no failed message
/// of that name.
#[tauri::command]
#[specta::specta]
pub async fn retry_outgoing_media(
    scope_id: U64Text,
    outgoing_id: String,
    client_token: String,
    app: AppHandle,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Option<OutgoingMedia>, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let open = OpenRuntime::clone(&lease);
    drop(lease);
    if client_token.is_empty() || client_token.len() > 128 {
        return Err(CommandError::Runtime {
            details: "client token must contain 1 to 128 UTF-8 bytes".to_owned(),
        }
        .into());
    }
    Ok(outbox_of(&app, &scope, &open).retry(&outgoing_id, client_token))
}

/// Removes a failed message and its kept attachments. Nobody has it. False when there is no failed message of that name.
#[tauri::command]
#[specta::specta]
pub async fn discard_outgoing_media(
    scope_id: U64Text,
    outgoing_id: String,
    app: AppHandle,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<bool, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let lease = runtime.lease()?;
    let open = OpenRuntime::clone(&lease);
    drop(lease);
    Ok(outbox_of(&app, &scope, &open).discard(&outgoing_id))
}

/// Up to `limit` bytes (1 MiB at most) of a kept attachment of a message on its way, from `offset`, as base64: for its
/// picture in the conversation. `index` is its place in the message. Null when there is none (any more); empty at the end.
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)] // the state is Tauri's
pub async fn read_outgoing_media(
    scope_id: U64Text,
    outgoing_id: String,
    index: u32,
    offset: U64Text,
    limit: u32,
    app: AppHandle,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Option<String>, OpenError> {
    if limit == 0 || limit > 1024 * 1024 {
        return Err(CommandError::InvalidMessageDraft {
            details: "invalid attachment byte range".to_owned(),
        }
        .into());
    }
    let scope = session.scope(scope_id.into())?;
    let lease = runtime.lease()?;
    let open = OpenRuntime::clone(&lease);
    drop(lease);
    let outbox = outbox_of(&app, &scope, &open);
    let read = tokio::task::spawn_blocking(move || {
        outbox.read(&outgoing_id, index as usize, offset.0, limit as usize)
    })
    .await
    .map_err(|_| CommandError::Runtime {
        details: "an attachment call stopped".to_owned(),
    })?;
    Ok(read.map(|bytes| STANDARD.encode(bytes)))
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
    send_draft_media,
    outgoing_media,
    retry_outgoing_media,
    discard_outgoing_media,
    read_outgoing_media,
]);
