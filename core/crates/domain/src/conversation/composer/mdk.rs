// SPDX-License-Identifier: AGPL-3.0-only
//! The composers of an account, over MDK's drafts and the account's outbox. The scope keeps them: what is written in a chat
//! outlives its screen. A text composer (`MdkText`) sends an answer in a thread or an edit.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, PoisonError, Weak},
};

use unicode_segmentation::UnicodeSegmentation;

use super::{
    keeper::{Composer, Drafts},
    mentions::MentionMember,
    text::{TextComposerPurpose, TextTarget},
};
use crate::{
    Core,
    api::{groups, media_write, messages, mutations, threads},
    chats::people::nicknames,
    conversation::{
        SelectedMessageDraft,
        content::Delivery,
        messages::MessageDraftAttachmentInput,
        timeline::{TimelineMessageRecord, timeline_record},
    },
    door::WeakCore,
    error::CommandError,
    ipc::U64Text,
    media::write::{
        DraftAttachmentRequest, DraftAttachmentStaging, TransferProgress,
        limits::{self, MediaUploadLimits},
    },
    runtime::RuntimePhase,
    scope::AccountScope,
    subscriptions::OpenError,
};

/// MDK and the outbox, for one chat of one account.
pub struct MdkDrafts {
    core: WeakCore,
    scope: Weak<AccountScope>,
    scope_id: U64Text,
    chat: String,
}

impl MdkDrafts {
    fn core(&self) -> Result<Core, OpenError> {
        // Neither is there once the account is no longer the active one.
        match (self.core.get(), self.scope.upgrade()) {
            (Some(core), Some(_)) => Ok(core),
            _ => Err(OpenError::SCOPE_CLOSED),
        }
    }
}

/// A name of one line, as it is shown in the text: none when nothing is left of it.
fn person_name(raw: Option<&str>) -> Option<String> {
    let line: String = raw?
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .filter(|character| !character.is_control())
        .collect();
    let name: String = line.graphemes(true).take(80).collect();
    (!name.is_empty()).then_some(name)
}

/// What stands for somebody whose name is not known, as the page shortens a key.
fn short_key(npub: &str) -> String {
    let chars: Vec<char> = npub.chars().collect();
    if chars.len() <= 20 {
        return npub.to_owned();
    }
    let start: String = chars[..12].iter().collect();
    let end: String = chars[chars.len() - 6..].iter().collect();
    format!("{start}…{end}")
}

/// A new name for a message on its way, and its token: 32 hexadecimal digits each.
fn new_name() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("the system's randomness");
    hex::encode(bytes)
}

impl Drafts for MdkDrafts {
    async fn read(&self) -> Result<SelectedMessageDraft, OpenError> {
        messages::selected_message_draft(&self.core()?, self.scope_id, self.chat.clone()).await
    }

    async fn save(
        &self,
        revision: U64Text,
        content: String,
        reply_to: Option<String>,
    ) -> Result<SelectedMessageDraft, OpenError> {
        let core = self.core()?;
        messages::save_message_draft_inputs_if_revision(
            &core,
            self.scope_id,
            revision,
            content,
            reply_to,
            Vec::new(),
        )
        .await
    }

    async fn clear(&self, revision: U64Text) -> Result<SelectedMessageDraft, OpenError> {
        messages::clear_message_draft_if_revision(&self.core()?, self.scope_id, revision).await
    }

    async fn members(&self) -> Result<Vec<MentionMember>, OpenError> {
        let core = self.core()?;
        let roster = groups::group_roster(&core, self.scope_id, self.chat.clone()).await?;
        let owner = self
            .scope
            .upgrade()
            .ok_or(OpenError::SCOPE_CLOSED)?
            .account()
            .account_id_hex
            .clone();
        let given = nicknames::snapshot_of(core.runtime()).given_by(&owner);
        Ok(roster
            .members
            .into_iter()
            .filter(|member| !member.is_self)
            .map(|member| MentionMember {
                display_name: person_name(given.get(&member.member_id_hex).map(String::as_str))
                    .or_else(|| person_name(member.display_name.as_deref()))
                    .unwrap_or_else(|| short_key(&member.npub)),
                account_id_hex: member.member_id_hex,
                npub: member.npub,
            })
            .collect())
    }

    async fn send_text(&self, text: String, reply_to: Option<String>) -> Result<(), OpenError> {
        let core = self.core()?;
        media_write::send_outgoing_text(
            &core,
            self.scope_id,
            self.chat.clone(),
            text,
            reply_to,
            new_name(),
            new_name(),
        )
        .await
        .map(drop)
    }

    async fn send_media(&self, revision: U64Text, ids: Vec<String>) -> Result<(), OpenError> {
        let core = self.core()?;
        media_write::send_draft_media(&core, self.scope_id, revision, ids, new_name(), new_name())
            .await
            .map(drop)
    }

    fn limits(&self) -> MediaUploadLimits {
        limits::LIMITS
    }

    async fn stage(
        &self,
        revision: U64Text,
        request: DraftAttachmentRequest,
        transfer_id: String,
    ) -> Result<DraftAttachmentStaging, OpenError> {
        let core = self.core()?;
        media_write::stage_draft_attachment(&core, self.scope_id, revision, request, transfer_id)
            .await
    }

    async fn progress(&self, transfer_id: String) -> Option<TransferProgress> {
        let core = self.core().ok()?;
        media_write::draft_transfer_progress(&core, self.scope_id, transfer_id)
            .await
            .ok()
            .flatten()
    }

    async fn cancel(&self, transfer_id: String) {
        if let Ok(core) = self.core() {
            let _ = media_write::cancel_draft_transfer(&core, self.scope_id, transfer_id).await;
        }
    }

    async fn remove(
        &self,
        revision: U64Text,
        content: String,
        reply_to: Option<String>,
        ids: Vec<String>,
    ) -> Result<SelectedMessageDraft, OpenError> {
        let core = self.core()?;
        let removed = ids
            .into_iter()
            .map(|id| MessageDraftAttachmentInput::Removed { id })
            .collect();
        messages::save_message_draft_inputs_if_revision(
            &core,
            self.scope_id,
            revision,
            content,
            reply_to,
            removed,
        )
        .await
    }
}

/// MDK, for a text composer of one chat of one account.
pub struct MdkText {
    core: WeakCore,
    scope: Weak<AccountScope>,
    scope_id: U64Text,
    chat: String,
    purpose: TextComposerPurpose,
}

impl MdkText {
    pub fn new(
        core: &Core,
        scope: &Arc<AccountScope>,
        chat: String,
        purpose: TextComposerPurpose,
    ) -> Self {
        Self {
            core: core.weak(),
            scope: Arc::downgrade(scope),
            scope_id: scope.id().wire(),
            chat,
            purpose,
        }
    }

    fn opened(&self) -> Result<(Core, Arc<AccountScope>), OpenError> {
        match (self.core.get(), self.scope.upgrade()) {
            (Some(core), Some(scope)) => Ok((core, scope)),
            _ => Err(OpenError::SCOPE_CLOSED),
        }
    }

    /// The message an edit changes, as the account reads it, while it can be edited.
    async fn editable(&self, id: &str) -> Result<Option<TimelineMessageRecord>, OpenError> {
        let (core, scope) = self.opened()?;
        let own = scope.account().account_id_hex.clone();
        let (chat, id) = (self.chat.clone(), id.to_owned());
        let row = messages::local(core.runtime(), &scope, move |open, account| {
            open.runtime.timeline_message(account, &chat, &id)
        })
        .await?;
        Ok(row
            .map(|row| timeline_record(&row, Some(&own)))
            .filter(|row| row.actions.edit))
    }
}

impl TextTarget for MdkText {
    async fn original(&self) -> Result<Option<String>, OpenError> {
        match &self.purpose {
            TextComposerPurpose::Thread => Ok(None),
            TextComposerPurpose::Edit { message_id_hex } => Ok(self
                .editable(message_id_hex)
                .await?
                .map(|row| row.plaintext)),
        }
    }

    async fn send(&self, text: String, parent: Option<String>) -> Result<(), OpenError> {
        let (core, _) = self.opened()?;
        match &self.purpose {
            TextComposerPurpose::Thread => {
                // The composer sends no answer without the message it goes to.
                let parent = parent.ok_or(CommandError::Runtime {
                    details: "thread parent is unavailable".to_owned(),
                })?;
                threads::send_thread_message(
                    &core,
                    self.scope_id,
                    self.chat.clone(),
                    parent,
                    text,
                    Vec::new(),
                )
                .await
                .map(drop)
            }
            TextComposerPurpose::Edit { message_id_hex } => {
                let row = self
                    .editable(message_id_hex)
                    .await?
                    .ok_or(OpenError::Command(CommandError::InvalidEditTarget))?;
                // A message that may not be published yet: MDK publishes the edit after it.
                match (row.client_token, row.delivery) {
                    (Some(token), Delivery::Sending) => {
                        messages::edit_local_message_with_client_token(
                            &core,
                            self.scope_id,
                            self.chat.clone(),
                            token,
                            text,
                            Vec::new(),
                            new_name(),
                        )
                        .await
                        .map(drop)
                    }
                    _ => mutations::edit_message(
                        &core,
                        self.scope_id,
                        self.chat.clone(),
                        message_id_hex.clone(),
                        text,
                    )
                    .await
                    .map(drop),
                }
            }
        }
    }
}

/// The account's composers, by chat (its id in lowercase hex).
#[derive(Default)]
pub struct Composers(Mutex<HashMap<String, Arc<Composer<MdkDrafts>>>>);

impl Composers {
    /// The chat's composer: the same one each time, so that nothing on its way is lost. True when it was made now.
    pub fn of(
        &self,
        core: &Core,
        scope: &Arc<AccountScope>,
        chat: &str,
    ) -> (Arc<Composer<MdkDrafts>>, bool) {
        let mut composers = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if composers.is_empty() {
            follow_runtime(core, scope);
        }
        let chat = chat.to_ascii_lowercase();
        if let Some(composer) = composers.get(&chat) {
            return (composer.clone(), false);
        }
        let composer = Composer::new(MdkDrafts {
            core: core.weak(),
            scope: Arc::downgrade(scope),
            scope_id: scope.id().wire(),
            chat: chat.clone(),
        });
        composers.insert(chat, composer.clone());
        (composer, true)
    }

    fn all(&self) -> Vec<Arc<Composer<MdkDrafts>>> {
        let composers = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        composers.values().cloned().collect()
    }
}

/// When the runtime runs again, what had to wait is done: a draft is read, or saved.
fn follow_runtime(core: &Core, scope: &Arc<AccountScope>) {
    let mut states = core.runtime().subscribe();
    let owner = Arc::downgrade(scope);
    scope.own(tokio::spawn(async move {
        let mut running = states.borrow_and_update().phase == RuntimePhase::Running;
        while states.changed().await.is_ok() {
            let now = states.borrow_and_update().phase == RuntimePhase::Running;
            if now && !running {
                let Some(scope) = owner.upgrade() else {
                    return;
                };
                for composer in scope.composers().all() {
                    composer.runtime_running().await;
                }
            }
            running = now;
        }
    }));
}
