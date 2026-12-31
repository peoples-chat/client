// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ComposerModel.swift (staging and submitting),
// whitenoise-ios/whitenoise-ios/Core/ConversationDraftStore.swift, whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift
// (restoring the draft, the Send tap, a refused size) and OutgoingSendSizeRejection.swift (ConversationSendRecovery)
//! What is written in one chat and its draft in MDK. It outlives the screen: the scope keeps it. The page keeps the text in
//! its field and tells each change; what it is told back it puts in the field only when the composer set the text itself
//! (a draft read, a person picked, a send, a text given back) and has had all of the page's changes.

use std::{
    collections::{HashMap, HashSet},
    future::Future,
    sync::{Arc, Mutex, MutexGuard, PoisonError, Weak},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use specta::Type;
use tokio::sync::{OwnedMutexGuard, watch};
use unicode_segmentation::UnicodeSegmentation;

use self::attach::{AttachmentRejection, StagingTile, Tile};
use super::mentions::{
    MentionMember, MentionText, canonical, displayed, picked, reconciled, trimmed,
};
use crate::{
    conversation::{
        SelectedMessageDraft, SelectedMessageDraftAttachment,
        outgoing::{MAX_MESSAGE_LENGTH, MAX_MESSAGE_LENGTH_U32, admits_text},
    },
    error::CommandError,
    ipc::{U64Text, redact},
    media::write::{
        DraftAttachmentRequest, DraftAttachmentStaging, TransferProgress, limits::MediaUploadLimits,
    },
    runtime::{RuntimeError, RuntimeErrorCode},
    subscriptions::{OpenError, Received, SubscriptionSource},
};

/// How long after the last change a draft is saved.
pub const SAVE_DELAY: Duration = Duration::from_millis(250);
/// How long a draft that could not be read is waited for, while the runtime does not run.
pub const LOAD_DELAYS: [Duration; 4] = [
    Duration::from_millis(250),
    Duration::from_millis(500),
    Duration::from_millis(1_000),
    Duration::from_millis(2_000),
];

/// Whether the draft was read. Until it is, nothing is sent: what was saved would be lost.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DraftLoad {
    Loading,
    Ready,
    Failed,
}

/// A composer as the page shows it.
#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ComposerState {
    /// What the field holds, as the composer has it: names where people are mentioned.
    pub text: String,
    /// Changes when the composer set the text itself. The page puts `text` in its field then, once `sequence` is that of its
    /// last change.
    pub text_revision: u32,
    /// The page's last change the composer has.
    pub sequence: U64Text,
    pub reply_to_message_id_hex: Option<String>,
    pub draft: DraftLoad,
    /// Why the draft could not be read, when it could not.
    pub load_error: Option<OpenError>,
    /// The saved draft is another one than the composer's. The user chooses (`resolveComposerConflict`).
    pub conflicted: bool,
    /// The draft's attachments, in its order, but those a media message took at its Send.
    pub attachments: Vec<SelectedMessageDraftAttachment>,
    /// The draft's revision as known, for reading its attachments.
    pub revision: Option<U64Text>,
    /// By how many characters the text, as it would be sent with the keys of who is mentioned, is too long.
    pub overage: Option<u32>,
    /// Who can be mentioned: the chat's members but the account, by the names the account knows them by. None while they
    /// are not known.
    pub members: Option<Vec<MentionMember>>,
    /// The files on their way into the draft, in the order they came, and those the Mac's picker still copies.
    pub staging: Vec<StagingTile>,
    /// The files that were refused (`attach.rs`).
    pub rejections: Vec<AttachmentRejection>,
    /// How many more files the message can take, at least one: what the photo picker is opened for.
    pub room: u32,
}
redact!(ComposerState);

/// A change the page made.
#[derive(Clone, Deserialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ComposerEdit {
    /// What the field holds now.
    Text { text: String },
    /// The member picked for what is typed after the "@" at the end.
    Mention { account_id_hex: String },
    /// The message to answer, or none.
    Reply { message_id_hex: Option<String> },
}
redact!(ComposerEdit);

/// What the composer asks of MDK and of the outbox.
pub trait Drafts: Send + Sync + 'static {
    fn read(&self) -> impl Future<Output = Result<SelectedMessageDraft, OpenError>> + Send;
    fn save(
        &self,
        revision: U64Text,
        content: String,
        reply_to: Option<String>,
    ) -> impl Future<Output = Result<SelectedMessageDraft, OpenError>> + Send;
    fn clear(
        &self,
        revision: U64Text,
    ) -> impl Future<Output = Result<SelectedMessageDraft, OpenError>> + Send;
    fn members(&self) -> impl Future<Output = Result<Vec<MentionMember>, OpenError>> + Send;
    /// Hands a text to the outbox, which sends it after the chat's messages before it.
    fn send_text(
        &self,
        text: String,
        reply_to: Option<String>,
    ) -> impl Future<Output = Result<(), OpenError>> + Send;
    /// Sends the draft's attachments `ids` with its text, through the outbox: the draft of `revision` lets go of them.
    fn send_media(
        &self,
        revision: U64Text,
        ids: Vec<String>,
    ) -> impl Future<Output = Result<(), OpenError>> + Send;
    /// What the screens refuse before reading a file.
    fn limits(&self) -> MediaUploadLimits;
    /// Prepares an attachment and adds it to the draft of `revision`; `transfer_id` follows and cancels the copy.
    fn stage(
        &self,
        revision: U64Text,
        request: DraftAttachmentRequest,
        transfer_id: String,
    ) -> impl Future<Output = Result<DraftAttachmentStaging, OpenError>> + Send;
    /// How far the copy `transfer_id` is; none when no copy of that name is under way.
    fn progress(
        &self,
        transfer_id: String,
    ) -> impl Future<Output = Option<TransferProgress>> + Send;
    /// Cancels the copy `transfer_id`: its stage answers `cancelled`.
    fn cancel(&self, transfer_id: String) -> impl Future<Output = ()> + Send;
    /// Saves the draft of `revision` with this text and answer and without the attachments `ids`.
    fn remove(
        &self,
        revision: U64Text,
        content: String,
        reply_to: Option<String>,
        ids: Vec<String>,
    ) -> impl Future<Output = Result<SelectedMessageDraft, OpenError>> + Send;
}

/// What a draft holds. The text is canonical.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Contents {
    text: String,
    reply_to: Option<String>,
}

impl Contents {
    fn blank(&self) -> bool {
        self.text.trim().is_empty() && self.reply_to.is_none()
    }

    fn of(draft: &SelectedMessageDraft) -> Self {
        Self {
            text: draft
                .draft
                .as_ref()
                .map(|draft| draft.content.clone())
                .unwrap_or_default(),
            reply_to: draft
                .draft
                .as_ref()
                .and_then(|draft| draft.reply_to_message_id_hex.clone()),
        }
    }
}

struct Inner {
    shown: MentionText,
    reply_to: Option<String>,
    draft: DraftLoad,
    load_error: Option<OpenError>,
    conflicted: bool,
    attachments: Vec<SelectedMessageDraftAttachment>,
    text_revision: u32,
    sequence: u64,
    /// None until it is read, and when it may have changed behind what is known.
    selected: Option<SelectedMessageDraft>,
    /// Changed since it was saved.
    dirty: bool,
    loading: bool,
    /// The draft's attachments a media message took at its Send; the draft lets go of them a moment later.
    claimed: HashSet<String>,
    members: Option<Vec<MentionMember>>,
    /// Which save is the one to make: an older timer saves nothing.
    saves: u64,
    staging: Vec<Tile>,
    rejections: Vec<AttachmentRejection>,
    /// The most attachments a message has.
    most: u32,
}

impl Inner {
    fn contents(&self) -> Contents {
        Contents {
            text: canonical(&self.shown, self.members.as_deref()),
            reply_to: self.reply_to.clone(),
        }
    }

    fn show(&mut self, contents: &Contents) {
        let members = self.members.clone().unwrap_or_default();
        self.shown = displayed(&contents.text, |npub| {
            members
                .iter()
                .find(|member| member.npub == npub)
                .map(|member| member.display_name.clone())
        });
        self.reply_to = contents.reply_to.clone();
        self.text_revision += 1;
    }

    /// Takes MDK's draft as the known one, with its attachments but those a media message took.
    fn adopt(&mut self, draft: &SelectedMessageDraft) {
        self.selected = Some(draft.clone());
        let all = draft
            .draft
            .as_ref()
            .map(|draft| draft.media_attachments.clone())
            .unwrap_or_default();
        // Once the draft let go of them, they are no longer kept out of it.
        self.claimed
            .retain(|id| all.iter().any(|attachment| &attachment.id == id));
        self.attachments = all
            .into_iter()
            .filter(|attachment| !self.claimed.contains(&attachment.id))
            .collect();
    }

    fn state(&self) -> ComposerState {
        let sent = canonical(&trimmed(&self.shown), self.members.as_deref());
        ComposerState {
            text: self.shown.text.clone(),
            text_revision: self.text_revision,
            sequence: U64Text(self.sequence),
            reply_to_message_id_hex: self.reply_to.clone(),
            draft: self.draft,
            load_error: self.load_error.clone(),
            conflicted: self.conflicted,
            attachments: self.attachments.clone(),
            revision: self.selected.as_ref().map(|draft| draft.revision),
            overage: overage(&sent),
            members: self.members.clone(),
            staging: self.staging.iter().map(|tile| tile.shown.clone()).collect(),
            rejections: self.rejections.clone(),
            room: self.room(self.most),
        }
    }
}

/// By how many characters a text is too long, counted as readers do.
pub fn overage(text: &str) -> Option<u32> {
    if admits_text(text) {
        return None;
    }
    let count = text.graphemes(true).count() - MAX_MESSAGE_LENGTH;
    Some(u32::try_from(count).unwrap_or(u32::MAX))
}

fn is_unavailable(error: &OpenError) -> bool {
    matches!(
        error,
        OpenError::Runtime(RuntimeError {
            code: RuntimeErrorCode::RuntimeUnavailable
        })
    )
}

fn is_conflict(error: &OpenError) -> bool {
    matches!(
        error,
        OpenError::Command(CommandError::MessageDraftRevisionConflict)
    )
}

/// One chat's composer.
pub struct Composer<D> {
    drafts: D,
    inner: Mutex<Inner>,
    /// Reads and saves, one at a time: each needs the revision the one before it made.
    queue: Arc<tokio::sync::Mutex<()>>,
    changes: watch::Sender<ComposerState>,
    /// Whether the members are known, or will not be.
    members_settled: watch::Sender<bool>,
    /// The changes of the draft the page makes, each holding the queue until it ends.
    leases: Mutex<(u64, HashMap<u64, OwnedMutexGuard<()>>)>,
    this: Weak<Self>,
}

impl<D: Drafts> Composer<D> {
    /// A composer, which reads its draft and its members at once.
    pub fn new(drafts: D) -> Arc<Self> {
        let inner = Inner {
            shown: MentionText::default(),
            reply_to: None,
            draft: DraftLoad::Loading,
            load_error: None,
            conflicted: false,
            attachments: Vec::new(),
            text_revision: 0,
            sequence: 0,
            selected: None,
            dirty: false,
            loading: false,
            claimed: HashSet::new(),
            members: None,
            saves: 0,
            staging: Vec::new(),
            rejections: Vec::new(),
            most: drafts.limits().max_attachment_count,
        };
        let (changes, _) = watch::channel(inner.state());
        let composer = Arc::new_cyclic(|this| Self {
            drafts,
            inner: Mutex::new(inner),
            queue: Arc::default(),
            changes,
            members_settled: watch::channel(false).0,
            leases: Mutex::default(),
            this: this.clone(),
        });
        composer.refresh_members();
        composer.load();
        composer
    }

    pub fn follow(&self) -> watch::Receiver<ComposerState> {
        self.changes.subscribe()
    }

    pub fn state(&self) -> ComposerState {
        self.lock().state()
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn publish(&self, inner: &Inner) {
        let next = inner.state();
        self.changes.send_if_modified(|state| {
            let changed = *state != next;
            *state = next;
            changed
        });
    }

    fn spawn<Work: Future<Output = ()> + Send + 'static>(
        &self,
        work: impl FnOnce(Arc<Self>) -> Work,
    ) {
        if let Some(this) = self.this.upgrade() {
            tokio::spawn(work(this));
        }
    }

    /// Reads who can be mentioned again: members come and go with the epochs.
    pub fn refresh_members(&self) {
        self.spawn(|this| async move {
            if let Ok(members) = this.drafts.members().await {
                let mut inner = this.lock();
                inner.members = Some(members);
                this.publish(&inner);
            }
            this.members_settled.send_replace(true);
        });
    }

    fn schedule_save(&self, inner: &mut Inner) {
        inner.saves += 1;
        let wanted = inner.saves;
        self.spawn(move |this| async move {
            tokio::time::sleep(SAVE_DELAY).await;
            let current = this.lock().saves == wanted;
            if current {
                this.save().await;
            }
        });
    }

    fn cancel_save(inner: &mut Inner) {
        inner.saves += 1;
    }

    fn edited(&self, inner: &mut Inner) {
        inner.dirty = true;
        self.publish(inner);
        self.schedule_save(inner);
    }

    async fn read(&self) -> Result<SelectedMessageDraft, OpenError> {
        self.lock().selected = None;
        let draft = self.drafts.read().await?;
        let mut inner = self.lock();
        inner.adopt(&draft);
        self.publish(&inner);
        Ok(draft)
    }

    /// Makes MDK's draft hold `next`. In the queue.
    async fn store(&self, next: Contents) -> Result<SelectedMessageDraft, OpenError> {
        let known = self.lock().selected.clone();
        let current = match known {
            Some(current) => current,
            None => self.read().await?,
        };
        if Contents::of(&current) == next {
            return Ok(current);
        }
        let holds_files = current
            .draft
            .as_ref()
            .is_some_and(|draft| !draft.media_attachments.is_empty());
        let draft = if next.blank() && !holds_files {
            if current.draft.is_none() {
                return Ok(current);
            }
            self.drafts.clear(current.revision).await?
        } else {
            self.drafts
                .save(current.revision, next.text, next.reply_to)
                .await?
        };
        let mut inner = self.lock();
        inner.adopt(&draft);
        self.publish(&inner);
        Ok(draft)
    }

    async fn save(&self) {
        let _queue = self.queue.lock().await;
        let now = {
            let mut inner = self.lock();
            if !inner.dirty || inner.conflicted || inner.draft == DraftLoad::Loading {
                return;
            }
            inner.dirty = false;
            inner.contents()
        };
        if let Err(error) = self.store(now).await {
            let mut inner = self.lock();
            inner.dirty = true;
            if is_conflict(&error) {
                inner.conflicted = true;
            }
            self.publish(&inner);
        }
    }

    /// Reads the saved draft. What was typed meanwhile stays.
    pub fn load(&self) {
        {
            let mut inner = self.lock();
            if inner.loading {
                return;
            }
            inner.loading = true;
        }
        self.spawn(|this| async move { this.loading().await });
    }

    async fn loading(&self) {
        let queue = self.queue.lock().await;
        let before = {
            let inner = self.lock();
            (!(inner.dirty && inner.draft == DraftLoad::Ready)).then(|| inner.contents())
        };
        if let Some(before) = before {
            let draft = self.read_patiently().await;
            let mentions = draft
                .as_ref()
                .and_then(|draft| draft.draft.as_ref())
                .is_some_and(|draft| draft.content.contains("@npub1"));
            if mentions {
                // Their names are shown for the keys.
                let mut settled = self.members_settled.subscribe();
                let _ = settled.wait_for(|settled| *settled).await;
            }
            let mut inner = self.lock();
            match draft {
                None => {
                    if inner.draft == DraftLoad::Loading {
                        inner.draft = DraftLoad::Failed;
                    }
                }
                Some(draft) => {
                    let saved = Contents::of(&draft);
                    let untouched = inner.contents() == before && !inner.dirty;
                    inner.draft = DraftLoad::Ready;
                    inner.load_error = None;
                    if untouched && saved != before {
                        inner.show(&saved);
                    }
                }
            }
            self.publish(&inner);
        }
        drop(queue);
        let mut inner = self.lock();
        inner.loading = false;
        if inner.dirty {
            self.schedule_save(&mut inner);
        }
    }

    /// None when it failed, which the state says.
    async fn read_patiently(&self) -> Option<SelectedMessageDraft> {
        let delays = LOAD_DELAYS.into_iter().map(Some).chain([None]);
        for delay in delays {
            match self.read().await {
                Ok(draft) => return Some(draft),
                Err(OpenError::Scope(_)) => return None,
                Err(error) => match delay {
                    Some(delay) if is_unavailable(&error) => tokio::time::sleep(delay).await,
                    _ => {
                        let mut inner = self.lock();
                        if inner.draft == DraftLoad::Loading {
                            inner.load_error = Some(error);
                        }
                        return None;
                    }
                },
            }
        }
        None
    }

    /// The screen is shown: the saved draft may be a newer one, and the members others. The page did not read a draft that
    /// had failed again while something typed was not saved; it stayed loading then.
    pub fn opened(&self) {
        let load = {
            let mut inner = self.lock();
            let failed = inner.draft == DraftLoad::Failed;
            if failed {
                inner.draft = DraftLoad::Loading;
                inner.load_error = None;
                self.publish(&inner);
            }
            // One that was not read is read whatever was typed: what was typed stays.
            failed || (!inner.dirty && !inner.conflicted)
        };
        self.refresh_members();
        if load {
            self.load();
        }
    }

    /// The runtime runs again: what had to wait is done.
    pub async fn runtime_running(&self) {
        let dirty = {
            let mut inner = self.lock();
            if inner.draft == DraftLoad::Failed {
                inner.draft = DraftLoad::Loading;
                inner.load_error = None;
                self.publish(&inner);
                drop(inner);
                self.load();
                return;
            }
            inner.dirty
        };
        if dirty {
            self.save().await;
        }
    }

    /// Saves now, as when the reader leaves.
    pub async fn flush(&self) {
        if self.lock().dirty {
            self.save().await;
        }
    }

    /// A change the page made. One older than a change the composer has is not taken.
    pub fn edit(&self, sequence: u64, edit: ComposerEdit) {
        let mut inner = self.lock();
        if sequence <= inner.sequence {
            return;
        }
        inner.sequence = sequence;
        match edit {
            ComposerEdit::Text { text } => {
                if text == inner.shown.text {
                    self.publish(&inner);
                    return;
                }
                inner.shown = MentionText {
                    mentions: reconciled(&inner.shown.mentions, &inner.shown.text, &text),
                    text,
                };
            }
            ComposerEdit::Mention { account_id_hex } => {
                let members = inner.members.as_deref().unwrap_or_default();
                let Some(member) = members
                    .iter()
                    .find(|member| member.account_id_hex == account_id_hex)
                    .cloned()
                else {
                    self.publish(&inner);
                    return;
                };
                inner.shown = picked(&inner.shown, &member);
                inner.text_revision += 1;
            }
            ComposerEdit::Reply { message_id_hex } => {
                let reply = message_id_hex.map(|id| id.to_ascii_lowercase());
                if reply == inner.reply_to {
                    self.publish(&inner);
                    return;
                }
                inner.reply_to = reply;
            }
        }
        self.edited(&mut inner);
    }

    /// Sends what is written, through the outbox: its attachments too when the draft has some. The composer is empty then,
    /// and the message is on its way. False when nothing was sent: the draft is not read, or nothing is written. Refused,
    /// what was taken is in the composer again if nothing was written since. `sequence` is the page's, as for `edit`: the
    /// page takes no state from before the Send for after it.
    pub async fn send(&self, sequence: u64) -> Result<bool, OpenError> {
        let (taken, media) = {
            let mut inner = self.lock();
            self.reached(&mut inner, sequence);
            if inner.draft == DraftLoad::Loading {
                self.publish(&inner);
                return Ok(false);
            }
            let text = canonical(&trimmed(&inner.shown), inner.members.as_deref());
            if !admits_text(&text) {
                self.publish(&inner);
                return Err(too_long());
            }
            let ids: Vec<String> = inner
                .attachments
                .iter()
                .map(|item| item.id.clone())
                .collect();
            if text.is_empty() && ids.is_empty() {
                self.publish(&inner);
                return Ok(false);
            }
            let taken = Contents {
                text,
                reply_to: inner.reply_to.take(),
            };
            inner.shown = MentionText::default();
            inner.text_revision += 1;
            if ids.is_empty() {
                self.edited(&mut inner);
            } else {
                // The draft lets go of them with the message: nothing is saved in between.
                Self::cancel_save(&mut inner);
                inner.dirty = false;
                inner.claimed.extend(ids.iter().cloned());
                let claimed = inner.claimed.clone();
                inner.attachments.retain(|item| !claimed.contains(&item.id));
                inner.rejections.clear();
                self.publish(&inner);
            }
            (taken, ids)
        };
        let sent = if media.is_empty() {
            self.drafts
                .send_text(taken.text.clone(), taken.reply_to.clone())
                .await
        } else {
            self.send_media(&taken, media.clone()).await
        };
        match sent {
            Ok(()) => Ok(true),
            Err(error) => {
                self.give_back(&taken, &media);
                Err(error)
            }
        }
    }

    /// Saves the message as it was at the Send into the draft, and sends the draft's attachments with it.
    async fn send_media(&self, taken: &Contents, ids: Vec<String>) -> Result<(), OpenError> {
        let queue = self.queue.clone().lock_owned().await;
        let known = self.lock().selected.clone();
        let current = match known {
            Some(current) => current,
            None => self.read().await?,
        };
        let draft = self
            .drafts
            .save(current.revision, taken.text.clone(), taken.reply_to.clone())
            .await;
        let sent = match draft {
            Ok(draft) => self.drafts.send_media(draft.revision, ids).await,
            Err(error) => Err(error),
        };
        // The draft is another one now.
        let _ = self.read().await;
        drop(queue);
        if sent.is_ok() {
            // What was written since goes into the next draft.
            let mut inner = self.lock();
            if !inner.contents().blank() {
                self.edited(&mut inner);
            }
        }
        sent
    }

    /// A message that was not taken: what it took is in the composer again, if nothing was written since.
    fn give_back(&self, taken: &Contents, ids: &[String]) {
        let mut inner = self.lock();
        for id in ids {
            inner.claimed.remove(id);
        }
        if let Some(draft) = inner.selected.clone() {
            inner.adopt(&draft);
        }
        if inner.shown.text.is_empty() && inner.reply_to.is_none() && !taken.blank() {
            inner.show(taken);
            self.edited(&mut inner);
        } else {
            self.publish(&inner);
        }
    }

    /// Sends a text another feature made, as an answer to the message being answered. What is typed stays. False when
    /// nothing was sent. `sequence` as for `send`.
    pub async fn send_prepared(&self, sequence: u64, text: String) -> Result<bool, OpenError> {
        let reply_to = {
            let mut inner = self.lock();
            self.reached(&mut inner, sequence);
            if inner.draft == DraftLoad::Loading || text.trim().is_empty() || !admits_text(&text) {
                self.publish(&inner);
                return if admits_text(&text) {
                    Ok(false)
                } else {
                    Err(too_long())
                };
            }
            let reply_to = inner.reply_to.take();
            if reply_to.is_some() {
                self.edited(&mut inner);
            } else {
                self.publish(&inner);
            }
            reply_to
        };
        self.drafts.send_text(text, reply_to).await.map(|()| true)
    }

    /// The page's changes up to `sequence` are had: what is published after this goes with them.
    fn reached(&self, inner: &mut Inner, sequence: u64) {
        inner.sequence = inner.sequence.max(sequence);
    }

    /// Ends a conflict: the composer's text is saved over the other one, or the other one is shown.
    pub async fn resolve_conflict(&self, keeps_own: bool) -> Result<(), OpenError> {
        let _queue = self.queue.lock().await;
        let fresh = self.read().await?;
        let mut inner = self.lock();
        if keeps_own {
            inner.dirty = true;
            self.schedule_save(&mut inner);
        } else {
            Self::cancel_save(&mut inner);
            inner.dirty = false;
            inner.show(&Contents::of(&fresh));
        }
        inner.conflicted = false;
        self.publish(&inner);
        Ok(())
    }

    /// Begins a change of the draft's attachments: what is typed is saved first, and the draft is answered as the composer
    /// has it. Nothing else changes the draft until `end_change` with the lease.
    pub async fn begin_change(&self) -> Result<(u64, SelectedMessageDraft), OpenError> {
        let queue = self.queue.clone().lock_owned().await;
        let now = {
            let mut inner = self.lock();
            Self::cancel_save(&mut inner);
            (inner.dirty && !inner.conflicted && inner.draft != DraftLoad::Loading).then(|| {
                inner.dirty = false;
                inner.contents()
            })
        };
        let stored = match now {
            Some(now) => self.store(now).await.map(Some),
            None => Ok(None),
        };
        let known = self.lock().selected.clone();
        let current = match stored {
            Ok(Some(current)) => Ok(current),
            Ok(None) => match known {
                Some(current) => Ok(current),
                None => self.read().await,
            },
            Err(error) => {
                let mut inner = self.lock();
                inner.dirty = true;
                if is_conflict(&error) {
                    inner.conflicted = true;
                }
                self.publish(&inner);
                Err(error)
            }
        };
        let current = match current {
            Ok(current) => current,
            Err(error) => {
                drop(queue);
                self.after_change();
                return Err(error);
            }
        };
        let mut leases = self.leases.lock().unwrap_or_else(PoisonError::into_inner);
        leases.0 += 1;
        let lease = leases.0;
        leases.1.insert(lease, queue);
        Ok((lease, current))
    }

    /// Ends a change of the draft: it is read again, as the change made another one.
    pub async fn end_change(&self, lease: u64) {
        let held = self
            .leases
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .1
            .remove(&lease);
        let Some(queue) = held else {
            return;
        };
        let _ = self.read().await;
        drop(queue);
        self.after_change();
    }

    fn after_change(&self) {
        let mut inner = self.lock();
        if inner.dirty {
            self.schedule_save(&mut inner);
        }
    }
}

/// What a page that shows a composer is sent: each change of it.
pub struct ComposerChanges(pub watch::Receiver<ComposerState>);

impl SubscriptionSource for ComposerChanges {
    type Item = ComposerState;
    // Only the latest counts.
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<ComposerState> {
        match self.0.changed().await {
            Ok(()) => Received::Item(self.0.borrow_and_update().clone()),
            Err(_) => Received::Ended(None),
        }
    }
}

/// A change of the draft the page makes: the draft as the composer has it, and the lease that ends the change.
#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DraftChange {
    pub lease: U64Text,
    pub draft: SelectedMessageDraft,
}
redact!(DraftChange);

pub(super) fn too_long() -> OpenError {
    OpenError::Command(CommandError::MessageTooLong {
        maximum: MAX_MESSAGE_LENGTH_U32,
    })
}

#[path = "attach.rs"]
pub mod attach;

#[cfg(test)]
#[path = "keeper_tests.rs"]
mod tests;
