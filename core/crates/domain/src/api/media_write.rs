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

use super::messages::{composer_of, for_user};
use crate::{
    Core,
    conversation::SelectedMessageDraft,
    ids::{group_id_from_hex, optional_message_id_hex},
    ipc::redact,
    media::write::{
        chosen::allowed_extensions,
        flow, limits,
        outbox::{MdkCourier, Outbox, OutgoingMediaChanged, send_draft, text_manifest},
        prepare::StagingDirectory,
    },
    ports::{CoreEvent, OpenPanel},
    runtime::OpenRuntime,
    scope::AccountScope,
};
pub use crate::{
    conversation::composer::keeper::voice::{VoiceOutcome, VoiceRecording},
    error::CommandError,
    ipc::U64Text,
    media::write::{
        DraftAttachmentRequest, DraftAttachmentStaging, DraftAttachmentUpload, MediaUploadLimits,
        TransferProgress,
        admission::AttachmentCandidate,
        chosen::{ChooseOutcome, ChooserKind},
        kinds::MediaAttachmentKind,
        outbox::OutgoingMedia,
        prepare::AttachmentSource,
        quality::MediaQuality,
    },
    messages::LocalSendAcceptance,
    subscriptions::OpenError,
};

crate::api! { $ media_write as media_write_api;
    /// What the screens refuse before reading a file: sizes and counts.
    fn media_upload_limits(core) -> MediaUploadLimits;

    /// The computer's open panel for the + menu's Photos and Videos or Files: several files, filtered as White Noise filters
    /// them. Each is answered with a handle for `stageDraftAttachment` (source `chosen`); the page never names their paths.
    /// `filterName` is what Windows and Linux show for the filter. A phone answers `unsupported`.
    async fn choose_attachment_files(core, kind: ChooserKind, filter_name: String)
        -> Result<ChooseOutcome, CommandError>;

    /// Forgets a chosen file the draft will not take. The file stays where it is. False when the handle names nothing.
    fn release_chosen_file(core, handle: String) -> bool;

    /// Prepares an attachment and adds it to the draft with this revision, after its others. A file comes by the handle the
    /// picker or the open panel gave (`pickMedia`, `takeIncomingShare`, `chooseAttachmentFiles`), never by a path. A picture is
    /// made smaller and
    /// loses its metadata; sound gets its waveform. Answers with the draft's new revision, or why nothing was added.
    /// `transferId` is a name of its own, to follow and cancel the copy.
    async fn stage_draft_attachment(core, scope_id: U64Text, revision: U64Text, request: DraftAttachmentRequest,
        transfer_id: String) -> Result<DraftAttachmentStaging, OpenError>;

    /// Uploads the draft's attachments `attachmentIds` names, in that order, when the user sends. The answer names the upload:
    /// send it with `sendMessageDraftWithUploads` and the same revision. `transferId` follows and cancels it.
    async fn upload_draft_attachments(core, scope_id: U64Text, revision: U64Text, attachment_ids: Vec<String>,
        transfer_id: String) -> Result<DraftAttachmentUpload, OpenError>;

    /// Sends the draft with its uploaded attachments and clears it, as `sendOutgoingText` sends a text without them.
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

    /// Sends the draft's attachments `attachmentIds` names with its text and answer, behind the screen (#1080): they are
    /// copied out of the draft into the account's outbox, the draft lets go of them, its text and its answer, and the message
    /// is uploaded and admitted there, after the chat's messages before it. Answers at once with the message (`outgoingId`, a
    /// name of the front end's, also for `draftTransferProgress`) and the draft's new revision. `outgoingMediaChanged` tells
    /// when it was sent or failed.
    async fn send_draft_media(core, scope_id: U64Text, revision: U64Text, attachment_ids: Vec<String>,
        outgoing_id: String, client_token: String) -> Result<SentDraftMedia, OpenError>;

    /// Sends a text behind the screen, as `sendDraftMedia` sends attachments: it is in the account's outbox from now on and
    /// admitted there, after the chat's messages before it, as an answer to `replyToMessageIdHex` when that is given. The
    /// text is as it is sent, with the keys of who is mentioned. Answers at once with the message (`outgoingId`, a name of the
    /// front end's). `MessageTooLong` when it is longer than `limits` allows, `GroupSendQueueFull` when the chat has as many
    /// messages on their way as it may: nothing is sent then. `outgoingMediaChanged` tells when it was sent or failed.
    async fn send_outgoing_text(core, scope_id: U64Text, group_id_hex: String, text: String,
        reply_to_message_id_hex: Option<String>, outgoing_id: String, client_token: String)
        -> Result<OutgoingMedia, OpenError>;

    /// Files for a composer's draft, before they are read (`conversation/composer/attach.rs`): each answer is the tile to
    /// bring its file by (`stageComposerAttachment`), or none when it was not taken. What does not fit is refused at once
    /// with its reason (the state's `rejections`, which those of earlier files leave), and new sound takes the place of the
    /// text. `inline`: the files come as bytes from the web view. `replacing`: the tiles `reserveComposerAttachments` gave
    /// them, in the same order; a file whose tile was taken out meanwhile is not taken.
    fn add_composer_attachments(core, scope_id: U64Text, group_id_hex: String, files: Vec<AttachmentCandidate>,
        inline: bool, replacing: Vec<String>) -> Result<Vec<Option<String>>, OpenError>;

    /// The file of a tile `addComposerAttachments` gave, into the draft after what it has, as `stageDraftAttachment` adds
    /// one; sound in place of the draft's earlier sound and text. The tile shows how far the copy is, and goes when it ends;
    /// a refusal stays in `rejections`. Answers when it ended. A tile taken out meanwhile adds nothing.
    async fn stage_composer_attachment(core, scope_id: U64Text, group_id_hex: String, id: String,
        source: AttachmentSource, quality: MediaQuality) -> Result<(), OpenError>;

    /// Tiles for what the Mac's picker is still copying (#1078), of these kinds, in this order: their ids, for
    /// `addComposerAttachments` when the files come, or `removeComposerAttachment`.
    fn reserve_composer_attachments(core, scope_id: U64Text, group_id_hex: String, kinds: Vec<MediaAttachmentKind>)
        -> Result<Vec<String>, OpenError>;

    /// Takes an attachment out of a composer's draft. One on its way in is cancelled, and a tile of the picker goes.
    async fn remove_composer_attachment(core, scope_id: U64Text, group_id_hex: String, id: String)
        -> Result<(), OpenError>;

    /// A refusal of a file the user has read.
    fn dismiss_composer_rejection(core, scope_id: U64Text, group_id_hex: String, id: String) -> Result<(), OpenError>;

    /// A hold on the microphone began (`conversation/composer/voice.rs`): what the composer has now decides whether the
    /// recording it ends is sent at once.
    fn begin_composer_voice_hold(core, scope_id: U64Text, group_id_hex: String) -> Result<(), OpenError>;

    /// A recording into a composer's draft as its voice note, in place of the text and of an earlier sound. `sendsWhenReady`:
    /// the hold ended it; the answer says to send it when nothing else changed the composer since the hold began and no
    /// message is being edited (`editing`). Refused when the message has as many attachments as it may.
    async fn add_composer_voice_note(core, scope_id: U64Text, group_id_hex: String, recording: VoiceRecording,
        sends_when_ready: bool, editing: bool, quality: MediaQuality) -> Result<VoiceOutcome, OpenError>;

    /// The chat's messages on their way: sending, failed, and those just sent, in the order they were sent in.
    async fn outgoing_media(core, scope_id: U64Text, group_id_hex: String) -> Result<Vec<OutgoingMedia>, OpenError>;

    /// Sends a failed message again from its kept attachments, with a new `clientToken`. Null when there is no failed message
    /// of that name.
    async fn retry_outgoing_media(core, scope_id: U64Text, outgoing_id: String, client_token: String)
        -> Result<Option<OutgoingMedia>, OpenError>;

    /// Removes a failed message and its kept attachments. Nobody has it. False when there is no failed message of that name.
    async fn discard_outgoing_media(core, scope_id: U64Text, outgoing_id: String) -> Result<bool, OpenError>;

    /// Up to `limit` bytes (1 MiB at most) of a kept attachment of a message on its way, from `offset`, as base64: for its
    /// picture in the conversation. `index` is its place in the message. Null when there is none (any more); empty at the end.
    async fn read_outgoing_media(core, scope_id: U64Text, outgoing_id: String, index: u32, offset: U64Text, limit: u32)
        -> Result<Option<String>, OpenError>;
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

pub async fn choose_attachment_files(
    core: &Core,
    kind: ChooserKind,
    filter_name: String,
) -> Result<ChooseOutcome, CommandError> {
    let panel = core.picker();
    let chosen = panel.choose_files(filter_name, allowed_extensions(kind));
    Ok(match chosen.await {
        OpenPanel::Chosen(paths) => {
            let (files, failed) = core.chosen_files().keep(paths);
            ChooseOutcome::Chosen { files, failed }
        }
        OpenPanel::Unsupported => ChooseOutcome::Unsupported,
        OpenPanel::Failed => ChooseOutcome::Failed,
    })
}

pub fn release_chosen_file(core: &Core, handle: String) -> bool {
    core.chosen_files().release(&handle)
}

pub async fn stage_draft_attachment(
    core: &Core,
    scope_id: U64Text,
    revision: U64Text,
    request: DraftAttachmentRequest,
    transfer_id: String,
) -> Result<DraftAttachmentStaging, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let revision = scope.drafts().get(revision)?;
    let open = OpenRuntime::clone(&lease);
    // A copy can take long, and MDK ends it by itself when the runtime closes: it does not keep suspension waiting.
    drop(lease);
    let staging = StagingDirectory(folder_in(core.cache_folder(), STAGING_DIRECTORY));
    // The system's encoder, where the app has one: Android's (#1085), and AVFoundation on a Mac and an iPhone (#1084); on
    // Windows and Linux a video goes as it was picked.
    flow::stage(
        scope,
        open,
        staging,
        &|handle| core.picked_files().path(handle),
        core.chosen_files(),
        core.video_shrinker(),
        revision,
        request,
        transfer_id,
    )
    .await
}

pub async fn send_draft_media(
    core: &Core,
    scope_id: U64Text,
    revision: U64Text,
    attachment_ids: Vec<String>,
    outgoing_id: String,
    client_token: String,
) -> Result<SentDraftMedia, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let revision = scope.drafts().get(revision)?;
    let open = OpenRuntime::clone(&lease);
    drop(lease);
    token_fits(&client_token)?;
    let outbox = outbox_of(core, &scope, &open);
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

pub async fn send_outgoing_text(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    text: String,
    reply_to_message_id_hex: Option<String>,
    outgoing_id: String,
    client_token: String,
) -> Result<OutgoingMedia, OpenError> {
    group_id_from_hex(&group_id_hex)?;
    let reply_to = optional_message_id_hex(reply_to_message_id_hex)?;
    token_fits(&client_token)?;
    let sent_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |time| time.as_secs());
    let manifest = text_manifest(
        outgoing_id,
        group_id_hex,
        client_token,
        text,
        reply_to,
        sent_at,
    )?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let open = OpenRuntime::clone(&lease);
    drop(lease);
    Ok(outbox_of(core, &scope, &open).add(manifest)?)
}

pub async fn outgoing_media(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<Vec<OutgoingMedia>, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let lease = core.runtime().lease()?;
    let open = OpenRuntime::clone(&lease);
    drop(lease);
    Ok(outbox_of(core, &scope, &open).list(&group_id_hex))
}

pub async fn retry_outgoing_media(
    core: &Core,
    scope_id: U64Text,
    outgoing_id: String,
    client_token: String,
) -> Result<Option<OutgoingMedia>, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let open = OpenRuntime::clone(&lease);
    drop(lease);
    token_fits(&client_token)?;
    Ok(outbox_of(core, &scope, &open).retry(&outgoing_id, client_token))
}

pub async fn discard_outgoing_media(
    core: &Core,
    scope_id: U64Text,
    outgoing_id: String,
) -> Result<bool, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let lease = core.runtime().lease()?;
    let open = OpenRuntime::clone(&lease);
    drop(lease);
    Ok(outbox_of(core, &scope, &open).discard(&outgoing_id))
}

pub async fn read_outgoing_media(
    core: &Core,
    scope_id: U64Text,
    outgoing_id: String,
    index: u32,
    offset: U64Text,
    limit: u32,
) -> Result<Option<String>, OpenError> {
    if limit == 0 || limit > 1024 * 1024 {
        return Err(CommandError::InvalidMessageDraft {
            details: "invalid attachment byte range".to_owned(),
        }
        .into());
    }
    let scope = core.session().scope(scope_id.into())?;
    let lease = core.runtime().lease()?;
    let open = OpenRuntime::clone(&lease);
    drop(lease);
    let outbox = outbox_of(core, &scope, &open);
    let read = tokio::task::spawn_blocking(move || {
        outbox.read(&outgoing_id, index as usize, offset.0, limit as usize)
    })
    .await
    .map_err(|_| CommandError::Runtime {
        details: "an attachment call stopped".to_owned(),
    })?;
    Ok(read.map(|bytes| STANDARD.encode(bytes)))
}

fn token_fits(client_token: &str) -> Result<(), CommandError> {
    if client_token.is_empty() || client_token.len() > 128 {
        return Err(CommandError::Runtime {
            details: "client token must contain 1 to 128 UTF-8 bytes".to_owned(),
        });
    }
    Ok(())
}

/// Where prepared copies wait for MDK, as White Noise's `WhiteNoiseMediaUploads`.
const STAGING_DIRECTORY: &str = "MediaUploads";

/// Where messages on their way keep their attachments, by account, until they are sent or discarded.
const OUTBOX_DIRECTORY: &str = "MediaOutbox";

/// `name` in the folder the core was given, or in the system's folder for temporary files when it was given none.
fn folder_in(folder: Option<&std::path::Path>, name: &str) -> std::path::PathBuf {
    folder.map_or_else(
        || std::env::temp_dir().join(name),
        |folder| folder.join(name),
    )
}

/// The account's outbox, opened at its first use with what an earlier run of the app left there.
pub(super) fn outbox_of(
    core: &Core,
    scope: &Arc<AccountScope>,
    open: &OpenRuntime,
) -> Arc<Outbox<MdkCourier>> {
    let account_id_hex = scope.account().account_id_hex.clone();
    let (teller, account) = (core.events(), account_id_hex.clone());
    let notify = Arc::new(move |shown: OutgoingMedia| {
        teller.tell(CoreEvent::OutgoingMediaChanged(OutgoingMediaChanged {
            account_id_hex: account.clone(),
            group_id_hex: shown.group_id_hex,
            id: shown.id,
        }));
    });
    scope.outbox().get(
        scope,
        open,
        || folder_in(core.device_folder(), OUTBOX_DIRECTORY).join(&account_id_hex),
        notify,
    )
}

pub fn add_composer_attachments(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    files: Vec<AttachmentCandidate>,
    inline: bool,
    replacing: Vec<String>,
) -> Result<Vec<Option<String>>, OpenError> {
    let (composer, _) = composer_of(core, scope_id, &group_id_hex)?;
    Ok(composer.add(&files, inline, &replacing))
}

pub async fn stage_composer_attachment(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    id: String,
    source: AttachmentSource,
    quality: MediaQuality,
) -> Result<(), OpenError> {
    let (composer, _) = composer_of(core, scope_id, &group_id_hex)?;
    composer.stage(&id, source, quality).await;
    Ok(())
}

pub fn reserve_composer_attachments(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    kinds: Vec<MediaAttachmentKind>,
) -> Result<Vec<String>, OpenError> {
    let (composer, _) = composer_of(core, scope_id, &group_id_hex)?;
    Ok(composer.reserve(&kinds))
}

pub async fn remove_composer_attachment(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    id: String,
) -> Result<(), OpenError> {
    let (composer, _) = composer_of(core, scope_id, &group_id_hex)?;
    composer.remove_attachment(&id).await
}

pub fn dismiss_composer_rejection(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    id: String,
) -> Result<(), OpenError> {
    let (composer, _) = composer_of(core, scope_id, &group_id_hex)?;
    composer.dismiss(&id);
    Ok(())
}

pub fn begin_composer_voice_hold(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<(), OpenError> {
    let (composer, _) = composer_of(core, scope_id, &group_id_hex)?;
    composer.hold_began();
    Ok(())
}

pub async fn add_composer_voice_note(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    recording: VoiceRecording,
    sends_when_ready: bool,
    editing: bool,
    quality: MediaQuality,
) -> Result<VoiceOutcome, OpenError> {
    let (composer, _) = composer_of(core, scope_id, &group_id_hex)?;
    composer
        .add_voice(recording, sends_when_ready, editing, quality)
        .await
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;
    use crate::{
        api::app::AppInfo,
        ports::picker::testing::Scripted,
        runtime::{
            MarmotHost, RuntimeOwner,
            testing::{self, MemorySecretStore},
        },
    };

    /// A computer whose panel gives these files, or does not open.
    fn panel(files: Option<Vec<PathBuf>>) -> Arc<Scripted> {
        Arc::new(Scripted {
            panel: files.map_or(OpenPanel::Failed, OpenPanel::Chosen),
            ..Scripted::default()
        })
    }

    /// A core that asks nothing of its runtime.
    fn builder() -> crate::CoreBuilder {
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        let about = AppInfo {
            version: "1.0.0".to_owned(),
            mdk_version: "1.0.0".to_owned(),
            mdk_commit: "0000000".to_owned(),
        };
        Core::builder(
            RuntimeOwner::new(MarmotHost::new(None, config)),
            about,
            Arc::new(|_: CoreEvent| {}),
        )
    }

    async fn chosen(core: &Core) -> ChooseOutcome {
        let outcome = choose_attachment_files(core, ChooserKind::Files, "Files".to_owned());
        outcome.await.expect("an answer")
    }

    #[tokio::test]
    async fn what_the_panel_gave_is_kept_by_a_handle_until_it_is_released() {
        let folder = tempfile::tempdir().expect("dir");
        let pdf = folder.path().join("Plan.pdf");
        std::fs::write(&pdf, b"%PDF").expect("write");
        let system = panel(Some(vec![pdf.clone(), folder.path().to_owned()]));
        let core = builder().picker(system.clone()).build();

        let ChooseOutcome::Chosen { files, failed } = chosen(&core).await else {
            panic!("chosen");
        };
        assert_eq!(failed, 1, "a folder is no file");
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].file_name, "Plan.pdf");
        let handle = files[0].handle.clone();
        assert_ne!(handle, pdf.to_string_lossy(), "the page never names a path");
        assert!(
            system.asked()[0].starts_with("panel Files: "),
            "{:?}",
            system.asked()
        );
        assert!(system.asked()[0].contains(" png "), "{:?}", system.asked());

        // A chosen file that is not wanted is forgotten, and stays.
        assert!(!release_chosen_file(&core, "chosen-404".to_owned()));
        assert!(!release_chosen_file(
            &core,
            pdf.to_string_lossy().into_owned()
        ));
        assert!(release_chosen_file(&core, handle.clone()));
        assert!(!release_chosen_file(&core, handle.clone()), "once");
        assert!(pdf.exists(), "the user's file stays");
        assert_eq!(core.chosen_files().take(&handle), None);
    }

    #[tokio::test]
    async fn a_panel_that_did_not_open_and_a_system_without_one_say_so() {
        let closed = builder().picker(panel(None)).build();
        assert!(matches!(chosen(&closed).await, ChooseOutcome::Failed));
        // A phone, and a core that was given no picker.
        assert!(matches!(
            chosen(&builder().build()).await,
            ChooseOutcome::Unsupported
        ));
    }
}
