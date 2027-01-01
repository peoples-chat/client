// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ComposerModel.swift (StagedOutgoingSend, stage,
// submitMedia, recoverSubmission: a media message is parked at the Send tap and uploaded behind it) and
// OutgoingSendQueue.swift, over White Noise's MDK v0.19.0: crates/marmot-app/src/runtime/draft_files.rs
// (open_message_draft_attachment_handoff), runtime/local_submissions.rs (upload_media_files_with_client_token,
// submit_media_attachments, local_send_status)
//! Messages on their way (#1080). On Send the draft's attachments are copied out of the draft into files of the
//! outbox, the draft lets go of them and of its text, and the message is uploaded and admitted here, behind the screen: the
//! composer is free at once. A text goes the same way without files, so that a chat's messages are admitted in the order
//! they were sent, whatever each waits for. A message that failed stays, with its files, until it is sent again or
//! discarded. What is on its way is written down beside its files, so a message the app quit on is there again, as failed,
//! when the app opens. See docs/uploads.md.

use std::{
    collections::HashMap,
    fs,
    future::Future,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, PoisonError, Weak},
};

use pc_media::kinds::MediaAttachmentKind;
use serde::{Deserialize, Serialize};
use specta::Type;
use tokio::task::JoinHandle;

use crate::{
    conversation::{
        Nature,
        outgoing::{MAX_MESSAGE_LENGTH_U32, admits_text},
    },
    error::CommandError,
    ipc::redact,
};

/// The file beside a message's attachments that says what it is.
const MANIFEST: &str = "message.json";
/// Messages that were sent stay listed for a while, until the conversation shows MDK's row of each.
const SENT_KEPT: usize = 32;
/// How many of a chat's messages may be on their way at a time. One more is refused with `GroupSendQueueFull`.
pub const ON_THE_WAY_MAXIMUM: usize = 200;

/// An attachment of a message on its way: what the draft said of it.
#[derive(Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OutgoingAttachment {
    /// Its id in the draft it came from.
    pub id: String,
    pub file_name: String,
    pub media_type: String,
    pub plaintext_size: u32,
    pub dim: Option<String>,
    pub thumbhash: Option<String>,
    pub duration_seconds: Option<f64>,
    /// What it is, by its type and its name. Not read from the manifest: told again from them (`described`).
    #[serde(skip_deserializing)]
    pub kind: MediaAttachmentKind,
    /// A GIF.
    #[serde(skip_deserializing)]
    pub is_gif: bool,
}
redact!(OutgoingAttachment);

impl OutgoingAttachment {
    /// With what its type and its name say it is.
    pub fn described(self) -> Self {
        let Nature { kind, is_gif, .. } = Nature::of(&self.media_type, &self.file_name);
        Self {
            kind,
            is_gif,
            ..self
        }
    }
}

/// How far a message on its way is.
#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum OutgoingMediaState {
    /// Uploaded, or waiting for the messages of the chat before it.
    Sending,
    /// MDK has it: its row takes this one's place.
    Sent,
    /// It was not sent. `error` is why; null when the app quit while it was sent.
    Failed { error: Option<CommandError> },
}
redact!(OutgoingMediaState);

/// A media message on its way, as the conversation shows it until MDK's row with its token is there.
#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OutgoingMedia {
    /// The name the front end gave it. Its upload's progress goes by it (`draftTransferProgress`).
    pub id: String,
    pub group_id_hex: String,
    /// Of its last attempt: MDK's row has it.
    pub client_token: String,
    /// As the draft had it, with the keys of who is mentioned.
    pub text: String,
    pub reply_to_message_id_hex: Option<String>,
    /// Unix seconds of the Send.
    #[specta(type = u32)]
    pub sent_at: u64,
    pub attachments: Vec<OutgoingAttachment>,
    pub state: OutgoingMediaState,
    /// Its attachments are still being copied out of the draft: none of them can be read yet.
    pub handing_over: bool,
}
redact!(OutgoingMedia);

/// A media message on its way changed: it was sent, failed, or is sent again. `outgoingMedia` has it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OutgoingMediaChanged {
    pub account_id_hex: String,
    pub group_id_hex: String,
    pub id: String,
}

/// What is written beside the files.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    id: String,
    group_id_hex: String,
    client_token: String,
    text: String,
    reply_to_message_id_hex: Option<String>,
    sent_at: u64,
    attachments: Vec<OutgoingAttachment>,
    /// Not on its way: it failed.
    failed: bool,
}

impl Manifest {
    fn shown(&self, state: OutgoingMediaState) -> OutgoingMedia {
        self.shown_as(state, false)
    }

    fn shown_as(&self, state: OutgoingMediaState, handing_over: bool) -> OutgoingMedia {
        OutgoingMedia {
            id: self.id.clone(),
            group_id_hex: self.group_id_hex.clone(),
            client_token: self.client_token.clone(),
            text: self.text.clone(),
            reply_to_message_id_hex: self.reply_to_message_id_hex.clone(),
            sent_at: self.sent_at,
            attachments: self.attachments.clone(),
            state,
            handing_over,
        }
    }
}

/// A message to send: its text, its answer and its files, in their order.
pub struct Delivery {
    pub id: String,
    pub group_id_hex: String,
    pub client_token: String,
    pub text: String,
    pub reply_to_message_id_hex: Option<String>,
    pub files: Vec<(PathBuf, OutgoingAttachment)>,
}
redact!(Delivery);

/// What carries a message to MDK. Tests have their own.
pub trait Courier: Send + Sync + 'static {
    /// Uploads the files and admits the message.
    fn deliver(&self, delivery: Delivery) -> impl Future<Output = Result<(), CommandError>> + Send;
    /// Whether MDK took the message with this token all the same, after a failure (`recoverSubmission`). Not knowing is no.
    fn admitted(&self, group_id_hex: &str, client_token: &str)
    -> impl Future<Output = bool> + Send;
}

/// Tells the front end that a message changed.
pub(crate) type Notify = Arc<dyn Fn(OutgoingMedia) + Send + Sync>;
/// Keeps a task the outbox started, so that it ends with the account's scope.
pub(crate) type Own = Arc<dyn Fn(JoinHandle<()>) + Send + Sync>;

struct Entry {
    manifest: Manifest,
    state: OutgoingMediaState,
    /// Begun at the Send tap; its files are not in its folder yet, and nothing of it is written down.
    handing_over: bool,
}

impl Entry {
    fn shown(&self) -> OutgoingMedia {
        self.manifest
            .shown_as(self.state.clone(), self.handing_over)
    }
}

/// One account's media messages on their way, in the folder `dir`.
pub struct Outbox<C: Courier> {
    dir: PathBuf,
    courier: Arc<C>,
    notify: Notify,
    own: Own,
    entries: Mutex<Vec<Entry>>,
    /// The end of each chat's line: what the next message waits for.
    turns: Mutex<HashMap<String, tokio::sync::oneshot::Receiver<()>>>,
    this: Weak<Self>,
}

impl<C: Courier> Outbox<C> {
    /// The outbox of `dir`, with what was written there. A message that was on its way when the app quit is failed now,
    /// unless MDK took it all the same: then it is done, and its files go.
    pub fn open(dir: PathBuf, courier: C, notify: Notify, own: Own) -> Arc<Self> {
        let mut interrupted = Vec::new();
        let mut entries = Vec::new();
        for manifest in read_manifests(&dir) {
            if !manifest.failed {
                interrupted.push(manifest.id.clone());
            }
            entries.push(Entry {
                manifest: Manifest {
                    failed: true,
                    ..manifest
                },
                state: OutgoingMediaState::Failed { error: None },
                handing_over: false,
            });
        }
        entries.sort_by_key(|entry| entry.manifest.sent_at);
        let outbox = Arc::new_cyclic(|this| Self {
            dir,
            courier: Arc::new(courier),
            notify,
            own,
            entries: Mutex::new(entries),
            turns: Mutex::default(),
            this: this.clone(),
        });
        for id in &interrupted {
            if let Some(manifest) = outbox.manifest(id) {
                write_manifest(&outbox.folder(id), &manifest);
            }
        }
        if !interrupted.is_empty() {
            let recovering = outbox.clone();
            outbox.spawn(async move { recovering.recover(interrupted).await });
        }
        outbox
    }

    fn entries(&self) -> MutexGuard<'_, Vec<Entry>> {
        self.entries.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Where a message's files and manifest are.
    pub fn folder(&self, id: &str) -> PathBuf {
        self.dir.join(id)
    }

    fn manifest(&self, id: &str) -> Option<Manifest> {
        self.entries()
            .iter()
            .find(|entry| entry.manifest.id == id)
            .map(|entry| entry.manifest.clone())
    }

    fn spawn(&self, work: impl Future<Output = ()> + Send + 'static) {
        (self.own)(tokio::spawn(work));
    }

    /// The chat's messages on their way, failed and just sent, in the order they were sent in.
    pub fn list(&self, group_id_hex: &str) -> Vec<OutgoingMedia> {
        self.entries()
            .iter()
            .filter(|entry| {
                entry
                    .manifest
                    .group_id_hex
                    .eq_ignore_ascii_case(group_id_hex)
            })
            .map(Entry::shown)
            .collect()
    }

    /// A message at the Send tap, while its files are copied into its folder: it is shown as sending from now on.
    /// [`add`](Self::add) sends it once they are there, or [`abandon`](Self::abandon) forgets it.
    pub fn begin(&self, manifest: Manifest) -> Result<OutgoingMedia, CommandError> {
        let shown = {
            let mut entries = self.entries();
            if entries.iter().any(|entry| entry.manifest.id == manifest.id) {
                return Err(CommandError::Runtime {
                    details: "an outgoing message needs a name of its own".to_owned(),
                });
            }
            room(&entries, &manifest.group_id_hex)?;
            let entry = Entry {
                manifest: Manifest {
                    failed: false,
                    ..manifest
                },
                state: OutgoingMediaState::Sending,
                handing_over: true,
            };
            let shown = entry.shown();
            entries.push(entry);
            shown
        };
        (self.notify)(shown.clone());
        Ok(shown)
    }

    /// Forgets a message that was begun and could not be handed over: it is in the draft still.
    pub fn abandon(&self, id: &str) {
        let shown = {
            let mut entries = self.entries();
            let Some(index) = entries
                .iter()
                .position(|entry| entry.manifest.id == id && entry.handing_over)
            else {
                return;
            };
            entries.remove(index).shown()
        };
        (self.notify)(shown);
    }

    /// A message whose files are in its folder now, to send. The manifest is written first: from then on it survives the app.
    /// One that was [begun](Self::begin) keeps its place.
    pub fn add(&self, manifest: Manifest) -> Result<OutgoingMedia, CommandError> {
        let id = manifest.id.clone();
        let manifest = Manifest {
            failed: false,
            ..manifest
        };
        let shown = {
            let mut entries = self.entries();
            let begun = entries.iter().position(|entry| entry.manifest.id == id);
            if begun.is_some_and(|index| !entries[index].handing_over) {
                return Err(CommandError::Runtime {
                    details: "an outgoing message needs a name of its own".to_owned(),
                });
            }
            if begun.is_none() {
                room(&entries, &manifest.group_id_hex)?;
            }
            write_manifest(&self.folder(&id), &manifest);
            let entry = Entry {
                manifest,
                state: OutgoingMediaState::Sending,
                handing_over: false,
            };
            let shown = entry.shown();
            match begun {
                Some(index) => entries[index] = entry,
                None => entries.push(entry),
            }
            shown
        };
        (self.notify)(shown.clone());
        self.start(id);
        Ok(shown)
    }

    /// Sends a message that failed again, from its files, with a new token. None when there is no failed one of that name.
    pub fn retry(&self, id: &str, client_token: String) -> Option<OutgoingMedia> {
        let shown = {
            let mut entries = self.entries();
            let entry = entries.iter_mut().find(|entry| entry.manifest.id == id)?;
            if !matches!(entry.state, OutgoingMediaState::Failed { .. }) {
                return None;
            }
            entry.manifest.client_token = client_token;
            entry.manifest.failed = false;
            entry.state = OutgoingMediaState::Sending;
            write_manifest(&self.folder(id), &entry.manifest);
            entry.manifest.shown(OutgoingMediaState::Sending)
        };
        (self.notify)(shown.clone());
        self.start(id.to_owned());
        Some(shown)
    }

    /// Removes a message that failed, and its files. Nobody has it. False when there is no failed one of that name.
    pub fn discard(&self, id: &str) -> bool {
        let shown = {
            let mut entries = self.entries();
            let Some(index) = entries.iter().position(|entry| {
                entry.manifest.id == id && matches!(entry.state, OutgoingMediaState::Failed { .. })
            }) else {
                return false;
            };
            entries.remove(index).shown()
        };
        let _ = fs::remove_dir_all(self.folder(id));
        // Its chat's windows let go of its row.
        (self.notify)(shown);
        true
    }

    /// Up to `limit` bytes of an attachment's file from `offset`, for its picture in the conversation. None when the message
    /// or the attachment is not here (any more); empty at the end.
    pub fn read(&self, id: &str, index: usize, offset: u64, limit: usize) -> Option<Vec<u8>> {
        let manifest = self.manifest(id)?;
        manifest.attachments.get(index)?;
        let mut file = fs::File::open(self.folder(id).join(index.to_string())).ok()?;
        file.seek(SeekFrom::Start(offset)).ok()?;
        let mut bytes = Vec::with_capacity(limit.min(1024 * 1024));
        file.take(limit as u64).read_to_end(&mut bytes).ok()?;
        Some(bytes)
    }

    /// Sends a message after the chat's messages before it. Its place in the line is taken now: they are admitted in the
    /// order they were sent in.
    fn start(&self, id: String) {
        let Some(outbox) = self.this.upgrade() else {
            return;
        };
        let Some(manifest) = self.manifest(&id) else {
            return;
        };
        let (done, finished) = tokio::sync::oneshot::channel::<()>();
        let before = self
            .turns
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(manifest.group_id_hex.to_ascii_lowercase(), finished);
        self.spawn(async move {
            if let Some(before) = before {
                // Its sender is dropped when the one before ends, however it ends.
                let _ = before.await;
            }
            outbox.run(id).await;
            drop(done);
        });
    }

    async fn run(&self, id: String) {
        let Some(manifest) = self.manifest(&id) else {
            return;
        };
        let folder = self.folder(&id);
        let delivery = Delivery {
            id: id.clone(),
            group_id_hex: manifest.group_id_hex.clone(),
            client_token: manifest.client_token.clone(),
            text: manifest.text.clone(),
            reply_to_message_id_hex: manifest.reply_to_message_id_hex.clone(),
            files: manifest
                .attachments
                .iter()
                .enumerate()
                .map(|(index, attachment)| (folder.join(index.to_string()), attachment.clone()))
                .collect(),
        };
        let outcome = match self.courier.deliver(delivery).await {
            Ok(()) => OutgoingMediaState::Sent,
            Err(_)
                if self
                    .courier
                    .admitted(&manifest.group_id_hex, &manifest.client_token)
                    .await =>
            {
                OutgoingMediaState::Sent
            }
            Err(error) => OutgoingMediaState::Failed { error: Some(error) },
        };
        self.settle(&id, outcome);
    }

    /// After a restart: what MDK took is done, the rest stays failed.
    async fn recover(&self, ids: Vec<String>) {
        for id in ids {
            let Some(manifest) = self.manifest(&id) else {
                continue;
            };
            if self
                .courier
                .admitted(&manifest.group_id_hex, &manifest.client_token)
                .await
            {
                self.settle(&id, OutgoingMediaState::Sent);
            }
        }
    }

    fn settle(&self, id: &str, state: OutgoingMediaState) {
        let shown = {
            let mut entries = self.entries();
            let Some(entry) = entries.iter_mut().find(|entry| entry.manifest.id == id) else {
                return;
            };
            entry.state = state.clone();
            entry.manifest.failed = matches!(state, OutgoingMediaState::Failed { .. });
            let shown = entry.manifest.shown(state.clone());
            if entry.manifest.failed {
                write_manifest(&self.folder(id), &entry.manifest);
            }
            if state == OutgoingMediaState::Sent {
                let sent: Vec<usize> = entries
                    .iter()
                    .enumerate()
                    .filter(|(_, entry)| entry.state == OutgoingMediaState::Sent)
                    .map(|(index, _)| index)
                    .collect();
                if sent.len() > SENT_KEPT
                    && let Some(oldest) = sent.first()
                {
                    entries.remove(*oldest);
                }
            }
            shown
        };
        if state == OutgoingMediaState::Sent {
            let _ = fs::remove_dir_all(self.folder(id));
        }
        (self.notify)(shown);
    }
}

/// Whether the front end's name for a message can name its folder: up to 64 letters, digits and dashes.
pub fn fits_as_name(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// A text to send as it is, with what it answers, or why it is not sent: empty, or longer than a text may be.
pub fn text_manifest(
    id: String,
    group_id_hex: String,
    client_token: String,
    text: String,
    reply_to_message_id_hex: Option<String>,
    sent_at: u64,
) -> Result<Manifest, CommandError> {
    if !fits_as_name(&id) {
        return Err(CommandError::InvalidMessageDraft {
            details: "an outgoing message needs a name of its own".to_owned(),
        });
    }
    if text.trim().is_empty() {
        return Err(CommandError::InvalidMessageDraft {
            details: "a text message has text".to_owned(),
        });
    }
    if !admits_text(&text) {
        return Err(CommandError::MessageTooLong {
            maximum: MAX_MESSAGE_LENGTH_U32,
        });
    }
    Ok(manifest(
        id,
        group_id_hex.to_ascii_lowercase(),
        client_token,
        text,
        reply_to_message_id_hex,
        sent_at,
        Vec::new(),
    ))
}

/// Refuses a message when its chat has as many on their way as it may.
fn room(entries: &[Entry], group_id_hex: &str) -> Result<(), CommandError> {
    let waiting = entries
        .iter()
        .filter(|entry| {
            entry.state == OutgoingMediaState::Sending
                && entry
                    .manifest
                    .group_id_hex
                    .eq_ignore_ascii_case(group_id_hex)
        })
        .count();
    if waiting < ON_THE_WAY_MAXIMUM {
        Ok(())
    } else {
        Err(CommandError::GroupSendQueueFull {
            group_id_hex: group_id_hex.to_ascii_lowercase(),
        })
    }
}

fn read_manifests(dir: &Path) -> Vec<Manifest> {
    let Ok(folders) = fs::read_dir(dir) else {
        return Vec::new();
    };
    folders
        .flatten()
        .filter_map(|folder| {
            let text = fs::read(folder.path().join(MANIFEST)).ok()?;
            let mut manifest: Manifest = serde_json::from_slice(&text).ok()?;
            manifest.attachments = (manifest.attachments.into_iter())
                .map(OutgoingAttachment::described)
                .collect();
            // A folder is named by its message.
            (folder.file_name().to_str() == Some(manifest.id.as_str())).then_some(manifest)
        })
        .collect()
}

/// Written beside the files, through a file of its own, so that a quit while it is written leaves the one before.
fn write_manifest(folder: &Path, manifest: &Manifest) {
    let Ok(text) = serde_json::to_vec(manifest) else {
        return;
    };
    if fs::create_dir_all(folder).is_err() {
        return;
    }
    let next = folder.join(format!("{MANIFEST}.next"));
    if fs::write(&next, text).is_ok() {
        let _ = fs::rename(&next, folder.join(MANIFEST));
    }
}

/// A new message's manifest, before its files are in its folder.
#[allow(clippy::too_many_arguments)]
pub fn manifest(
    id: String,
    group_id_hex: String,
    client_token: String,
    text: String,
    reply_to_message_id_hex: Option<String>,
    sent_at: u64,
    attachments: Vec<OutgoingAttachment>,
) -> Manifest {
    Manifest {
        id,
        group_id_hex,
        client_token,
        text,
        reply_to_message_id_hex,
        sent_at,
        attachments,
        failed: false,
    }
}

pub use mdk::{MdkCourier, OutboxSlot, send_draft};

/// The outbox over MDK.
mod mdk {
    use std::{
        path::PathBuf,
        sync::{Arc, OnceLock, Weak},
    };

    use marmot_app::{
        self as app, MediaFileTransferControl, MediaFileUploadAttachmentRequest,
        MediaFileUploadRequest,
    };
    use tokio::sync::broadcast;

    use super::{
        Courier, Delivery, MediaAttachmentKind, Notify, Outbox, OutgoingAttachment, OutgoingMedia,
        manifest,
    };
    use crate::{
        conversation::{
            SelectedMessageDraft, messages::retry::Retries, mutations::pending::PendingActions,
        },
        error::CommandError,
        ids::{group_id_from_hex, optional_message_id_hex},
        media::write::{flow::media_error, uploads::Phase},
        messages::newest_second,
        radio,
        runtime::OpenRuntime,
        scope::AccountScope,
        subscriptions::OpenError,
    };

    /// Carries a message to MDK: uploads its files, then admits it in the chat's order of sends. One without files is a
    /// text, as the composer sends it.
    pub struct MdkCourier {
        scope: Weak<AccountScope>,
        open: OpenRuntime,
    }

    fn closed() -> CommandError {
        CommandError::Runtime {
            details: "the account's scope ended".to_owned(),
        }
    }

    impl Courier for MdkCourier {
        async fn deliver(&self, delivery: Delivery) -> Result<(), CommandError> {
            let scope = self.scope.upgrade().ok_or_else(closed)?;
            if delivery.files.is_empty() {
                return self.deliver_text(&scope, delivery).await;
            }
            let uploads = scope.attachments().uploads.clone();
            uploads.bind(&scope);
            let sizes = delivery
                .files
                .iter()
                .map(|(_, attachment)| u64::from(attachment.plaintext_size))
                .collect();
            let transfer = uploads.start(delivery.id.clone(), Phase::Upload, sizes)?;
            let group = group_id_from_hex(&delivery.group_id_hex)?;
            let account = scope.account().account_ref.clone();
            let request = MediaFileUploadRequest {
                attachments: delivery
                    .files
                    .iter()
                    .map(|(path, attachment)| MediaFileUploadAttachmentRequest {
                        source_path: path.to_string_lossy().into_owned(),
                        expected_size: Some(u64::from(attachment.plaintext_size)),
                        file_name: attachment.file_name.clone(),
                        media_type: attachment.media_type.clone(),
                        dim: attachment.dim.clone(),
                        thumbhash: attachment.thumbhash.clone(),
                    })
                    .collect(),
                caption: None,
                send: false,
                blossom_server: None,
                message_tags: Vec::new(),
            };
            let (uploaded, _) = self
                .open
                .runtime
                .upload_media_files_with_client_token(
                    &account,
                    &group,
                    request,
                    transfer.control(),
                    delivery.client_token.clone(),
                )
                .await
                .map_err(media_error)?;
            drop(transfer);
            let references = uploaded
                .attachments
                .into_iter()
                .map(|attachment| attachment.reference)
                .collect();
            let caption = (!delivery.text.is_empty()).then_some(delivery.text);
            let newest = newest_second(&self.open, &account, &delivery.group_id_hex).await;
            scope
                .sends()
                .admitted(&delivery.group_id_hex, newest, || {
                    self.open.runtime.submit_media_attachments(
                        &account,
                        &group,
                        references,
                        caption,
                        delivery.reply_to_message_id_hex,
                        delivery.client_token,
                    )
                })
                .await
                .map_err(media_error)?;
            Ok(())
        }

        async fn admitted(&self, group_id_hex: &str, client_token: &str) -> bool {
            let (Some(scope), Ok(group)) = (self.scope.upgrade(), group_id_from_hex(group_id_hex))
            else {
                return false;
            };
            let (open, account, token) = (
                self.open.clone(),
                scope.account().account_ref.clone(),
                client_token.to_owned(),
            );
            let status = tokio::task::spawn_blocking(move || {
                open.runtime.local_send_status(&account, &group, &token)
            })
            .await;
            matches!(
                status,
                Ok(Ok(Some(
                    app::LocalSendStatus::Queued { .. }
                        | app::LocalSendStatus::EngineOwned { .. }
                        | app::LocalSendStatus::Completed(_)
                )))
            )
        }
    }

    impl MdkCourier {
        /// Admits a text, or an answer, in the chat's order of sends. A text alone can go by radio too.
        async fn deliver_text(
            &self,
            scope: &Arc<AccountScope>,
            delivery: Delivery,
        ) -> Result<(), CommandError> {
            let group = group_id_from_hex(&delivery.group_id_hex)?;
            let target = optional_message_id_hex(delivery.reply_to_message_id_hex)?;
            let account = scope.account().account_ref.clone();
            let newest = newest_second(&self.open, &account, &delivery.group_id_hex).await;
            let radio_text = target.is_none().then(|| delivery.text.clone());
            let before = radio::scope::now_seconds();
            let (text, token) = (delivery.text, delivery.client_token);
            let accepted = scope
                .sends()
                .admitted(&delivery.group_id_hex, newest, || async {
                    match target {
                        Some(target) => {
                            self.open
                                .runtime
                                .submit_tagged_reply(
                                    &account,
                                    &group,
                                    target,
                                    text,
                                    Vec::new(),
                                    token,
                                )
                                .await
                        }
                        None => {
                            self.open
                                .runtime
                                .submit_tagged_text(&account, &group, text, Vec::new(), token)
                                .await
                        }
                    }
                })
                .await
                .map_err(CommandError::from)?;
            if let Some(text) = radio_text {
                let sent_between = before..=radio::scope::now_seconds();
                let group = hex::encode(group.as_slice());
                radio::scope::after_submit(
                    scope,
                    &group,
                    &accepted.message_id_hex,
                    text,
                    sent_between,
                );
            }
            Ok(())
        }
    }

    /// An account's outbox, opened at its first use, and the chats whose messages on their way changed.
    pub struct OutboxSlot {
        outbox: OnceLock<Arc<Outbox<MdkCourier>>>,
        changes: broadcast::Sender<String>,
        /// MDK's messages that are tried again: on their way too, so the same windows are told.
        retries: Arc<Retries>,
        /// The edits, deletions and reactions on their way, which the same windows show.
        pending: Arc<PendingActions>,
    }

    impl Default for OutboxSlot {
        fn default() -> Self {
            let changes = broadcast::Sender::new(64);
            Self {
                outbox: OnceLock::new(),
                retries: Arc::new(Retries::new(changes.clone())),
                pending: Arc::new(PendingActions::new(changes.clone())),
                changes,
            }
        }
    }

    impl OutboxSlot {
        /// The account's messages of MDK's that are tried again (`conversation/messages/retry.rs`).
        pub fn retries(&self) -> Arc<Retries> {
            Arc::clone(&self.retries)
        }

        /// The account's edits, deletions and reactions on their way (`conversation/mutations/pending.rs`).
        pub fn pending(&self) -> Arc<PendingActions> {
            Arc::clone(&self.pending)
        }

        /// The chats, by their id in lowercase hex, whose messages on their way changed. The open windows follow it.
        pub fn follow(&self) -> broadcast::Receiver<String> {
            self.changes.subscribe()
        }

        /// The outbox in `dir`, which tells the front end through `notify`, and the windows of the chat.
        pub fn get(
            &self,
            scope: &Arc<AccountScope>,
            open: &OpenRuntime,
            dir: impl FnOnce() -> PathBuf,
            notify: Notify,
        ) -> Arc<Outbox<MdkCourier>> {
            self.outbox
                .get_or_init(|| {
                    let changes = self.changes.clone();
                    let notify: Notify = Arc::new(move |shown: OutgoingMedia| {
                        // No window is open: nobody to tell.
                        let _ = changes.send(shown.group_id_hex.to_ascii_lowercase());
                        notify(shown);
                    });
                    let owner = Arc::downgrade(scope);
                    let own = Arc::new(move |task: tokio::task::JoinHandle<()>| {
                        if let Some(scope) = owner.upgrade() {
                            scope.own(task);
                        }
                    });
                    let courier = MdkCourier {
                        scope: Arc::downgrade(scope),
                        open: open.clone(),
                    };
                    Outbox::open(dir(), courier, notify, own)
                })
                .clone()
        }
    }

    /// Takes the attachments `attachment_ids` names, the text and the answer out of the draft `revision` names, into the
    /// outbox as the message `id`, and sends it there. Answers the message and the draft without them.
    #[allow(clippy::too_many_arguments)]
    pub async fn send_draft(
        scope: &AccountScope,
        open: &OpenRuntime,
        outbox: &Outbox<MdkCourier>,
        revision: app::MessageDraftRevision,
        attachment_ids: Vec<String>,
        id: String,
        client_token: String,
        sent_at: u64,
    ) -> Result<(OutgoingMedia, SelectedMessageDraft), OpenError> {
        let invalid = |details: &str| -> OpenError {
            CommandError::InvalidMessageDraft {
                details: details.to_owned(),
            }
            .into()
        };
        if !super::fits_as_name(&id) {
            return Err(invalid("an outgoing message needs a name of its own"));
        }
        if attachment_ids.is_empty() {
            return Err(invalid("a media message has attachments"));
        }
        let account = scope.account().account_ref.clone();
        let group_id_hex = revision.group_id_hex().to_owned();
        let (reading, account_ref, group) = (open.clone(), account.clone(), group_id_hex.clone());
        let selected = tokio::task::spawn_blocking(move || {
            reading.app.selected_message_draft(&account_ref, &group)
        })
        .await
        .map_err(|_| closed())??;
        if selected.revision != revision {
            return Err(CommandError::MessageDraftRevisionConflict.into());
        }
        let draft = selected
            .draft
            .ok_or_else(|| invalid("the draft is empty"))?;
        let attachments = attachment_ids
            .iter()
            .map(|wanted| {
                draft
                    .media_attachments
                    .iter()
                    .find(|attachment| attachment.id == *wanted)
                    .map(|attachment| OutgoingAttachment {
                        id: attachment.id.clone(),
                        file_name: attachment.file_name.clone(),
                        media_type: attachment.media_type.clone(),
                        plaintext_size: u32::try_from(attachment.plaintext_size)
                            .unwrap_or(u32::MAX),
                        dim: attachment.dim.clone(),
                        thumbhash: attachment.thumbhash.clone(),
                        duration_seconds: attachment.duration_seconds,
                        kind: MediaAttachmentKind::default(),
                        is_gif: false,
                    })
                    .map(OutgoingAttachment::described)
                    .ok_or_else(|| invalid("draft attachment is missing"))
            })
            .collect::<Result<Vec<_>, _>>()?;

        let manifest = manifest(
            id.clone(),
            group_id_hex,
            client_token,
            draft.content,
            draft.reply_to_message_id_hex,
            sent_at,
            attachments,
        );
        // It is in its chat from now on, as sending.
        outbox.begin(manifest.clone())?;
        let abandon = |error: OpenError| {
            outbox.abandon(&id);
            error
        };
        // The copies: MDK lends a plaintext file of each, which is moved into the message's folder.
        let folder = outbox.folder(&id);
        let copied = copy_out(open, &account, &revision, &attachment_ids, &folder).await;
        if let Err(error) = copied {
            let _ = std::fs::remove_dir_all(&folder);
            return Err(abandon(error));
        }
        // The draft lets go of them, and of the text and the answer, which are the message's now.
        let (saving, account_ref, saved_revision) =
            (open.clone(), account.clone(), revision.clone());
        let removed = attachment_ids
            .iter()
            .map(|id| app::MessageDraftAttachmentInput::Removed(id.clone()))
            .collect();
        let saved = tokio::task::spawn_blocking(move || {
            saving.app.save_message_draft_inputs_if_revision(
                &account_ref,
                &saved_revision,
                "",
                None,
                removed,
            )
        })
        .await
        .map_err(|_| closed());
        let saved = match saved {
            Ok(Ok(saved)) => saved,
            Ok(Err(error)) => {
                let _ = std::fs::remove_dir_all(&folder);
                return Err(abandon(CommandError::from(error).into()));
            }
            Err(error) => {
                let _ = std::fs::remove_dir_all(&folder);
                return Err(abandon(error.into()));
            }
        };
        let shown = outbox
            .add(manifest)
            .map_err(|error| abandon(error.into()))?;
        Ok((shown, scope.drafts().selected(saved)))
    }

    /// Each attachment's plaintext into `folder`, named by its place.
    async fn copy_out(
        open: &OpenRuntime,
        account: &str,
        revision: &app::MessageDraftRevision,
        attachment_ids: &[String],
        folder: &std::path::Path,
    ) -> Result<(), OpenError> {
        std::fs::create_dir_all(folder).map_err(|_| unwritable())?;
        for (index, attachment_id) in attachment_ids.iter().enumerate() {
            let handoff = open
                .runtime
                .open_message_draft_attachment_handoff(
                    account,
                    revision.clone(),
                    attachment_id.clone(),
                    Arc::new(MediaFileTransferControl::default()),
                )
                .await
                .map_err(CommandError::from)?
                .ok_or_else(|| CommandError::InvalidMessageDraft {
                    details: "draft attachment is missing".to_owned(),
                })?;
            let target = folder.join(index.to_string());
            let (from, to) = (handoff.path.clone(), target.clone());
            let moved = tokio::task::spawn_blocking(move || {
                std::fs::rename(&from, &to).or_else(|_| std::fs::copy(&from, &to).map(|_| ()))
            })
            .await;
            let _ = open
                .runtime
                .release_attachment_handoff(&handoff.lease)
                .await;
            if !matches!(moved, Ok(Ok(()))) {
                return Err(unwritable());
            }
        }
        Ok(())
    }

    fn unwritable() -> OpenError {
        CommandError::Runtime {
            details: "the attachments could not be kept for their send".to_owned(),
        }
        .into()
    }
}

#[cfg(test)]
#[path = "outbox_tests.rs"]
mod tests;
