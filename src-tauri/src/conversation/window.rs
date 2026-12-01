// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/conversation_window.rs (the snapshot)
// and commands/conversation_window.rs (what to open). The difference between two snapshots is ours.
//! A window over a conversation, sent as what changed in it.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    sync::{Arc, Mutex, PoisonError},
};

use marmot_app::{self as app, conversation_presentation as presentation};
use serde::{Deserialize, Serialize};
use specta::Type;

use super::{
    cache::ConversionCache,
    timeline::{TimelineMessageRecord, count},
};
use crate::{
    chats::{AvatarAsset, ConversationPresentation, EpochMs, GroupLifecycleState, SelectedAvatar},
    error::CommandError,
    ids::optional_message_id_hex,
    ipc::{U64Text, redact, saturating_u32},
};

/// Where a window opens. No way of opening marks anything as read.
#[derive(Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ConversationOpenTarget {
    /// The first unread message of an accepted conversation, or the latest message.
    Automatic,
    /// Follows the latest message.
    Latest,
    Message {
        message_id_hex: String,
    },
}
redact!(ConversationOpenTarget);

impl TryFrom<ConversationOpenTarget> for app::ConversationOpenTarget {
    type Error = CommandError;

    fn try_from(value: ConversationOpenTarget) -> Result<Self, CommandError> {
        Ok(match value {
            ConversationOpenTarget::Automatic => Self::Automatic,
            ConversationOpenTarget::Latest => Self::Latest,
            ConversationOpenTarget::Message { message_id_hex } => {
                Self::Message(target_message(message_id_hex)?)
            }
        })
    }
}

/// The message a command names. A blank one is `ConversationWindowInvalidTarget`, a malformed one `InvalidHex`.
pub(crate) fn target_message(message_id_hex: String) -> Result<String, CommandError> {
    optional_message_id_hex(Some(message_id_hex))?
        .ok_or(CommandError::ConversationWindowInvalidTarget)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ConversationPageDirection {
    Older,
    Newer,
}

impl From<ConversationPageDirection> for app::ConversationPageDirection {
    fn from(value: ConversationPageDirection) -> Self {
        match value {
            ConversationPageDirection::Older => Self::Older,
            ConversationPageDirection::Newer => Self::Newer,
        }
    }
}

/// Which state of which window. A window that was opened again has another generation.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ConversationWindowRevision {
    pub generation: String,
    pub sequence: U64Text,
}
redact!(ConversationWindowRevision);

impl From<app::ConversationWindowRevision> for ConversationWindowRevision {
    fn from(value: app::ConversationWindowRevision) -> Self {
        Self {
            generation: value.generation,
            sequence: U64Text(value.sequence),
        }
    }
}

from_native! {
    ConversationParticipation from presentation::ConversationParticipation {
        PendingInvitation,
        Active,
        Leaving,
        Left,
        Removed,
        Disbanded,
        Unavailable,
        /// This device was removed while another one of the account stays. Not shown as "removed from the group".
        DeviceRemoved,
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConversationCapabilities {
    pub participation: ConversationParticipation,
    pub is_self_admin: bool,
    pub is_last_admin: bool,
    pub can_send: bool,
    pub can_invite: bool,
    pub can_edit_group: bool,
    pub can_leave: bool,
    pub requires_self_demote_before_leave: bool,
    pub can_cancel_leave: bool,
    pub can_enable_disbanding: bool,
    pub can_disband: bool,
}
redact!(ConversationCapabilities);

impl From<presentation::ConversationCapabilities> for ConversationCapabilities {
    fn from(value: presentation::ConversationCapabilities) -> Self {
        Self {
            participation: value.participation.into(),
            is_self_admin: value.is_self_admin,
            is_last_admin: value.is_last_admin,
            can_send: value.can_send,
            can_invite: value.can_invite,
            can_edit_group: value.can_edit_group,
            can_leave: value.can_leave,
            requires_self_demote_before_leave: value.requires_self_demote_before_leave,
            can_cancel_leave: value.can_cancel_leave,
            can_enable_disbanding: value.can_enable_disbanding,
            can_disband: value.can_disband,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConversationHeader {
    pub selected: ConversationPresentation,
    pub member_count: Option<u32>,
    pub archived: bool,
    /// Absent until MDK has the group's live state. Until then nothing can be done in the conversation and `lifecycle`
    /// says nothing: show the messages and no warning.
    pub epoch: Option<U64Text>,
    pub lifecycle: GroupLifecycleState,
    pub disbanding: bool,
    pub unrecoverable: bool,
    pub capabilities: ConversationCapabilities,
    pub avatar_asset: Option<AvatarAsset>,
}
redact!(ConversationHeader);

impl From<presentation::ConversationHeader> for ConversationHeader {
    fn from(value: presentation::ConversationHeader) -> Self {
        Self {
            selected: value.selected.into(),
            member_count: value.member_count.map(count),
            archived: value.archived,
            epoch: value.epoch.map(U64Text),
            lifecycle: lifecycle(value.lifecycle),
            disbanding: value.disbanding,
            unrecoverable: value.unrecoverable,
            capabilities: value.capabilities.into(),
            avatar_asset: value.avatar_asset.map(Into::into),
        }
    }
}

fn lifecycle(value: app::AppGroupLifecycleState) -> GroupLifecycleState {
    use app::AppGroupLifecycleState as Native;
    match value {
        Native::Stable => GroupLifecycleState::Stable,
        Native::PendingPublish => GroupLifecycleState::PendingPublish,
        Native::Merging => GroupLifecycleState::Merging,
        Native::Recovering => GroupLifecycleState::Recovering,
        Native::Unrecoverable => GroupLifecycleState::Unrecoverable,
        Native::Disbanded => GroupLifecycleState::Disbanded,
    }
}

/// A person the window's messages refer to. Not a list of members.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConversationIdentity {
    pub account_id_hex: String,
    pub display_name: String,
    pub avatar: SelectedAvatar,
    pub has_cached_profile: bool,
    pub avatar_asset: Option<AvatarAsset>,
}
redact!(ConversationIdentity);

impl From<presentation::ConversationIdentity> for ConversationIdentity {
    fn from(value: presentation::ConversationIdentity) -> Self {
        Self {
            account_id_hex: value.account_id_hex,
            display_name: value.display_name,
            avatar: value.avatar.into(),
            has_cached_profile: value.has_cached_profile,
            avatar_asset: value.avatar_asset.map(Into::into),
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConversationSystemReferences {
    pub system_type: String,
    pub actor: Option<String>,
    pub subject: Option<String>,
}
redact!(ConversationSystemReferences);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConversationReaction {
    pub emoji: String,
    pub count: u32,
    /// Some of those who reacted. `count` counts all.
    pub reactors: Vec<String>,
    pub viewer_reacted: bool,
    /// The first reaction with this emoji, which has the picture of a custom one.
    pub reaction_message_id_hex: Option<String>,
}
redact!(ConversationReaction);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConversationReactions {
    pub total_count: u32,
    pub total_kinds: u32,
    pub items: Vec<ConversationReaction>,
    pub omitted_kinds: u32,
}
redact!(ConversationReactions);

impl From<presentation::ConversationReactions> for ConversationReactions {
    fn from(value: presentation::ConversationReactions) -> Self {
        Self {
            total_count: saturating_u32(value.total_count),
            total_kinds: saturating_u32(value.total_kinds),
            items: value
                .items
                .into_iter()
                .map(|item| ConversationReaction {
                    emoji: item.emoji,
                    count: saturating_u32(item.count),
                    reactors: item.reactors,
                    viewer_reacted: item.viewer_reacted,
                    reaction_message_id_hex: item.reaction_message_id_hex,
                })
                .collect(),
            omitted_kinds: saturating_u32(value.omitted_kinds),
        }
    }
}

/// Who a message refers to. Each id here has an identity in the window; an absent one is unknown and not to be looked up.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConversationMessageReferences {
    pub message_id_hex: String,
    pub sender: Option<String>,
    pub reply_author: Option<String>,
    pub mentions: Vec<String>,
    /// There may be more mentions. Not a count.
    pub mentions_truncated: bool,
    pub reply_mentions: Vec<String>,
    pub reply_mentions_truncated: bool,
    pub system: Option<ConversationSystemReferences>,
    pub reactions: ConversationReactions,
}
redact!(ConversationMessageReferences);

impl From<presentation::ConversationMessageReferences> for ConversationMessageReferences {
    fn from(value: presentation::ConversationMessageReferences) -> Self {
        Self {
            message_id_hex: value.message_id_hex,
            sender: value.sender,
            reply_author: value.reply_author,
            mentions: value.mentions,
            mentions_truncated: value.mentions_truncated,
            reply_mentions: value.reply_mentions,
            reply_mentions_truncated: value.reply_mentions_truncated,
            system: value.system.map(|system| ConversationSystemReferences {
                system_type: system.system_type,
                actor: system.actor,
                subject: system.subject,
            }),
            reactions: value.reactions.into(),
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConversationOpenReadState {
    pub initialized: bool,
    pub last_read_message_id_hex: Option<String>,
    #[specta(type = Option<u32>)]
    pub last_read_timeline_at: Option<u64>,
    pub manually_marked_unread: bool,
    pub unread_count: u32,
    pub unread_mention_count: u32,
    pub first_unread_message_id_hex: Option<String>,
}
redact!(ConversationOpenReadState);

impl From<app::ConversationOpenReadState> for ConversationOpenReadState {
    fn from(value: app::ConversationOpenReadState) -> Self {
        Self {
            initialized: value.initialized,
            last_read_message_id_hex: value.last_read_message_id_hex,
            last_read_timeline_at: value.last_read_timeline_at,
            manually_marked_unread: value.manually_marked_unread,
            unread_count: count(value.unread_count),
            unread_mention_count: count(value.unread_mention_count),
            first_unread_message_id_hex: value.first_unread_message_id_hex,
        }
    }
}

#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SelectedMessageDraftAttachment {
    pub id: String,
    pub file_name: String,
    pub media_type: String,
    pub plaintext_size: u32,
    pub dim: Option<String>,
    pub thumbhash: Option<String>,
    pub duration_seconds: Option<f64>,
    pub waveform_samples: Vec<f64>,
    /// Its bytes are a file in MDK's media store.
    pub file_backed: bool,
}
redact!(SelectedMessageDraftAttachment);

impl From<app::SelectedMessageDraftAttachment> for SelectedMessageDraftAttachment {
    fn from(value: app::SelectedMessageDraftAttachment) -> Self {
        Self {
            id: value.id,
            file_name: value.file_name,
            media_type: value.media_type,
            plaintext_size: count(value.plaintext_size),
            dim: value.dim,
            thumbhash: value.thumbhash,
            duration_seconds: value.duration_seconds,
            waveform_samples: value.waveform_samples,
            file_backed: value.file_backed,
        }
    }
}

#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SelectedMessageDraftContent {
    pub group_id_hex: String,
    pub content: String,
    pub reply_to_message_id_hex: Option<String>,
    pub media_attachments: Vec<SelectedMessageDraftAttachment>,
    pub created_at_ms: EpochMs,
    pub updated_at_ms: EpochMs,
}
redact!(SelectedMessageDraftContent);

impl From<app::SelectedMessageDraftContent> for SelectedMessageDraftContent {
    fn from(value: app::SelectedMessageDraftContent) -> Self {
        Self {
            group_id_hex: value.group_id_hex,
            content: value.content,
            reply_to_message_id_hex: value.reply_to_message_id_hex,
            media_attachments: value
                .media_attachments
                .into_iter()
                .map(Into::into)
                .collect(),
            created_at_ms: EpochMs(value.created_at_ms),
            updated_at_ms: EpochMs(value.updated_at_ms),
        }
    }
}

#[derive(Clone, PartialEq, Serialize, Type)]
pub struct SelectedMessageDraft {
    /// Names MDK's revision, which stays in Rust, as long as the window shows it. Another one means the draft changed.
    pub revision: U64Text,
    pub draft: Option<SelectedMessageDraftContent>,
}
redact!(SelectedMessageDraft);

/// The revision of the draft a window shows. An older one would conflict in MDK, so it is not kept.
#[derive(Clone, Default)]
pub struct DraftRevisions(Arc<Mutex<Option<(u64, app::MessageDraftRevision)>>>);

impl DraftRevisions {
    fn record(&self, revision: app::MessageDraftRevision) -> U64Text {
        let mut shown = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let id = match &*shown {
            Some((id, known)) if *known == revision => *id,
            Some((id, _)) => id + 1,
            None => 1,
        };
        *shown = Some((id, revision));
        U64Text(id)
    }

    /// The revision that the window names `id`, or none when the draft has changed since.
    pub fn get(&self, id: U64Text) -> Option<app::MessageDraftRevision> {
        let shown = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        shown
            .as_ref()
            .filter(|(known, _)| *known == id.0)
            .map(|(_, revision)| revision.clone())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ConversationAnchorKind {
    Empty,
    /// The window follows the latest message.
    Latest,
    FirstUnread,
    Message,
    Retained,
    /// The message left; this is the next one that stayed.
    RecoveredNext,
    /// The message left and so did all after it; this is the one before.
    RecoveredPrevious,
}

/// The message the window is around. `index` is its place in `order`.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
pub struct ConversationAnchorOutcome {
    pub kind: ConversationAnchorKind,
    /// Absent when the conversation is empty.
    pub index: Option<u32>,
}
redact!(ConversationAnchorOutcome);

impl From<app::ConversationOpenAnchorOutcome> for ConversationAnchorOutcome {
    fn from(value: app::ConversationOpenAnchorOutcome) -> Self {
        use ConversationAnchorKind as Kind;
        use app::ConversationOpenAnchorOutcome as Native;
        let (kind, index) = match value {
            Native::Empty => (Kind::Empty, None),
            Native::Latest { index } => (Kind::Latest, Some(index)),
            Native::FirstUnread { index } => (Kind::FirstUnread, Some(index)),
            Native::Message { index } => (Kind::Message, Some(index)),
            Native::Retained { index } => (Kind::Retained, Some(index)),
            Native::RecoveredNext { index } => (Kind::RecoveredNext, Some(index)),
            Native::RecoveredPrevious { index } => (Kind::RecoveredPrevious, Some(index)),
        };
        Self {
            kind,
            index: index.map(saturating_u32),
        }
    }
}

/// The message with what it refers to.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
pub struct ConversationMessage {
    pub timeline: TimelineMessageRecord,
    pub references: ConversationMessageReferences,
}
redact!(ConversationMessage);

/// A window's new state, as what is different from the one before. The first has every message and identity.
#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConversationWindowUpdate {
    /// What the window's commands take.
    pub revision: ConversationWindowRevision,
    pub header: ConversationHeader,
    /// The ids of all messages, oldest first.
    pub order: Vec<String>,
    /// The messages that are new or changed, in the window's order.
    pub upserts: Vec<ConversationMessage>,
    /// The messages that are no longer in the window.
    pub removed: Vec<String>,
    /// The identities that are new or changed.
    pub identity_upserts: Vec<ConversationIdentity>,
    /// The account ids that nothing in the window refers to any more.
    pub identities_removed: Vec<String>,
    pub read_state: ConversationOpenReadState,
    pub draft: SelectedMessageDraft,
    pub pending_confirmation: bool,
    pub anchor: ConversationAnchorOutcome,
    pub has_more_before: bool,
    pub has_more_after: bool,
}
redact!(ConversationWindowUpdate);

/// What a window's front end has. Every snapshot is given to it once, in order.
#[derive(Default)]
pub struct ConversationDiff {
    cache: ConversionCache,
    references: HashMap<String, presentation::ConversationMessageReferences>,
    identities: BTreeMap<String, presentation::ConversationIdentity>,
    drafts: DraftRevisions,
}

impl ConversationDiff {
    /// The revisions of the drafts this sends.
    pub fn drafts(&self) -> DraftRevisions {
        self.drafts.clone()
    }

    pub fn update(
        &mut self,
        snapshot: app::ConversationWindowSnapshot,
    ) -> ConversationWindowUpdate {
        let page = snapshot.page.page();
        let mut before = std::mem::take(&mut self.references);
        let mut order = Vec::with_capacity(page.messages.len());
        let mut upserts = Vec::new();
        let rows = page.messages.iter().zip(snapshot.presentation.messages);
        for (index, (row, references)) in rows.enumerate() {
            let trusted = snapshot.page.authenticated_system_content(index).is_some();
            let (timeline, changed) = self.cache.row(row, trusted);
            let id = row.message_id_hex.clone();
            let known = before.remove(&id);
            if changed || known.as_ref() != Some(&references) {
                upserts.push(ConversationMessage {
                    timeline: timeline.clone(),
                    references: references.clone().into(),
                });
            }
            order.push(id.clone());
            self.references.insert(id, references);
        }
        let mut removed: Vec<String> = before.into_keys().collect();
        removed.sort_unstable();
        self.cache
            .retain(&order.iter().map(String::as_str).collect::<HashSet<_>>());

        let identities = snapshot.presentation.identities;
        let identities_removed = self
            .identities
            .keys()
            .filter(|id| !identities.contains_key(*id))
            .cloned()
            .collect();
        let identity_upserts = identities
            .iter()
            .filter(|(id, identity)| self.identities.get(*id) != Some(*identity))
            .map(|(_, identity)| identity.clone().into())
            .collect();
        self.identities = identities;

        ConversationWindowUpdate {
            revision: snapshot.revision.into(),
            header: snapshot.presentation.header.into(),
            order,
            upserts,
            removed,
            identity_upserts,
            identities_removed,
            read_state: snapshot.read_state.into(),
            draft: SelectedMessageDraft {
                revision: self.drafts.record(snapshot.draft.revision),
                draft: snapshot.draft.draft.map(Into::into),
            },
            pending_confirmation: snapshot.pending_confirmation,
            anchor: snapshot.anchor.into(),
            has_more_before: page.has_more_before,
            has_more_after: page.has_more_after,
        }
    }
}

/// What an open window's commands need.
#[derive(Clone)]
pub struct ConversationCommands {
    pub window: app::ConversationWindowHandle,
    pub generation: String,
    pub drafts: DraftRevisions,
}

impl ConversationCommands {
    /// The revision in MDK's form. One of another window is refused.
    pub fn revision(
        &self,
        revision: ConversationWindowRevision,
    ) -> Result<app::ConversationWindowRevision, CommandError> {
        if revision.generation != self.generation {
            return Err(CommandError::ConversationWindowWrongGeneration);
        }
        Ok(app::ConversationWindowRevision {
            generation: revision.generation,
            sequence: revision.sequence.0,
        })
    }
}

#[cfg(test)]
#[path = "window_tests.rs"]
mod tests;
