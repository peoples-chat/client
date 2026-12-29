// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/media.rs (upload_message_draft_attachments),
// conversation_window.rs (stage_message_draft_attachment_file, read_message_draft_attachment) and local_submissions.rs
// (send_message_draft_with_client_token with uploads), and whitenoise-ios/whitenoise-ios/Conversation/MediaFileUpload.swift
//! Attachments: uploads. An attachment goes into the draft first, from a file or from bytes, made ready as White Noise iOS
//! makes it; the draft's attachments are uploaded when the user sends, and the draft is sent with them. Every command names
//! the scope it is for. See docs/uploads.md.

use serde::Serialize;
use specta::Type;

use super::messages::for_user;
use crate::{
    Core,
    conversation::SelectedMessageDraft,
    ipc::redact,
    media::write::{flow, limits, outbox::OutgoingMedia},
    runtime::OpenRuntime,
};
pub use crate::{
    ipc::U64Text,
    media::write::{DraftAttachmentUpload, MediaUploadLimits, TransferProgress},
    messages::LocalSendAcceptance,
    subscriptions::OpenError,
};

crate::api! { $ media_write as media_write_api;
    /// What the screens refuse before reading a file: sizes and counts.
    fn media_upload_limits(core) -> MediaUploadLimits;

    /// Uploads the draft's attachments `attachmentIds` names, in that order, when the user sends. The answer names the upload:
    /// send it with `sendMessageDraftWithUploads` and the same revision. `transferId` follows and cancels it.
    async fn upload_draft_attachments(core, scope_id: U64Text, revision: U64Text, attachment_ids: Vec<String>,
        transfer_id: String) -> Result<DraftAttachmentUpload, OpenError>;

    /// Sends the draft with its uploaded attachments and clears it, as `sendMessageDraftWithClientToken` does without them.
    async fn send_message_draft_with_uploads(core, scope_id: U64Text, revision: U64Text, upload_id: U64Text,
        client_token: String) -> Result<LocalSendAcceptance, OpenError>;

    /// Forgets an upload that will not be sent, as when the draft changed. One that is not known is no error.
    async fn release_draft_upload(core, scope_id: U64Text, upload_id: U64Text) -> Result<(), OpenError>;

    /// How far a copy or an upload is. Null when none of that name is under way.
    async fn draft_transfer_progress(core, scope_id: U64Text, transfer_id: String)
        -> Result<Option<TransferProgress>, OpenError>;

    /// Cancels a copy or an upload: it answers `cancelled`. One that is not under way is no error. Once MDK stores the message,
    /// a send can no longer be cancelled.
    async fn cancel_draft_transfer(core, scope_id: U64Text, transfer_id: String) -> Result<(), OpenError>;

    /// Up to `limit` bytes (1 MiB at most) of an attachment of the draft, from `offset`, as base64: for its preview in the
    /// composer. Null when the draft has no such attachment; empty at the end. A changed draft is a conflict.
    async fn read_draft_attachment(core, scope_id: U64Text, revision: U64Text, attachment_id: String, offset: U64Text,
        limit: u32) -> Result<Option<String>, OpenError>;
}

pub fn media_upload_limits(_core: &Core) -> MediaUploadLimits {
    limits::LIMITS
}

pub async fn upload_draft_attachments(
    core: &Core,
    scope_id: U64Text,
    revision: U64Text,
    attachment_ids: Vec<String>,
    transfer_id: String,
) -> Result<DraftAttachmentUpload, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let revision = scope.drafts().get(revision)?;
    let open = OpenRuntime::clone(&lease);
    drop(lease);
    flow::upload(scope, open, revision, attachment_ids, transfer_id).await
}

pub async fn send_message_draft_with_uploads(
    core: &Core,
    scope_id: U64Text,
    revision: U64Text,
    upload_id: U64Text,
    client_token: String,
) -> Result<LocalSendAcceptance, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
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

pub async fn release_draft_upload(
    core: &Core,
    scope_id: U64Text,
    upload_id: U64Text,
) -> Result<(), OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    scope.attachments().uploads.forget(upload_id.0);
    Ok(())
}

pub async fn draft_transfer_progress(
    core: &Core,
    scope_id: U64Text,
    transfer_id: String,
) -> Result<Option<TransferProgress>, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    Ok(scope.attachments().uploads.progress(&transfer_id))
}

pub async fn cancel_draft_transfer(
    core: &Core,
    scope_id: U64Text,
    transfer_id: String,
) -> Result<(), OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    scope.attachments().uploads.cancel(&transfer_id);
    Ok(())
}

pub async fn read_draft_attachment(
    core: &Core,
    scope_id: U64Text,
    revision: U64Text,
    attachment_id: String,
    offset: U64Text,
    limit: u32,
) -> Result<Option<String>, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let revision = scope.drafts().get(revision)?;
    let lease = core.runtime().lease()?;
    let open = OpenRuntime::clone(&lease);
    drop(lease);
    flow::read(&scope, open, revision, attachment_id, offset.0, limit).await
}

/// What `sendDraftMedia` did: the message on its way, and the draft without it.
#[derive(Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SentDraftMedia {
    pub outgoing: OutgoingMedia,
    pub draft: SelectedMessageDraft,
}
redact!(SentDraftMedia);
