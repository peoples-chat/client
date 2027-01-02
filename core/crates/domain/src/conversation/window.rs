// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/conversation_window.rs (the snapshot)
// and commands/conversation_window.rs (what to open). The difference between two snapshots is ours.
//! A window over a conversation, sent as what changed in it.

use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

use cgka_traits::app_event::MARMOT_APP_EVENT_KIND_CHAT;
use marmot_app::{self as app, conversation_presentation as presentation};
use pc_media::kinds::MediaAttachmentKind;
use serde::{Deserialize, Serialize};
use specta::Type;

use super::{
    Delivery,
    actions::{Deletion, actions_of},
    cache::ConversionCache,
    messages::retry::Retries,
    mutations::{
        pending::PendingActions,
        press::{ReactionPress, press},
    },
    outgoing::{Awaiting, Outgoing, OutgoingRow},
    polls::clock::PollClock,
    timeline::{TimelineMessageRecord, count},
    withheld::Withheld,
};
use crate::{
    calls::line::{CallLine, SignalRow},
    chats::list::{
        AvatarAsset, ConversationPresentation, EpochMs, GroupLifecycleState, SelectedAvatar,
    },
    error::CommandError,
    ids::optional_message_id_hex,
    ipc::{U64Text, from_native, redact, saturating_u32},
    messages::DraftRevisions,
    radio::{
        overlay::{ChatOverlay, Neighbors, RadioOverlay, RadioRow, Slot, neighbors, place},
        view::MessageRadio,
    },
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
pub fn target_message(message_id_hex: String) -> Result<String, CommandError> {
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
    /// An admin of a group, not of a chat of two, deletes others' chat messages for everyone (`Deletion::Moderated`).
    pub can_moderate: bool,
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
            can_moderate: false,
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
    /// Whether something can be written here, and why not.
    pub composer: Composer,
    pub avatar_asset: Option<AvatarAsset>,
}
redact!(ConversationHeader);

/// Whether something can be written in a chat.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Composer {
    Open,
    /// An invitation, which is accepted or declined before anything can be written.
    Invitation,
    /// Not yet: MDK does not have the group's live state, or the group is busy.
    GettingReady,
    /// Nothing can be written here; the composer gives way to why.
    Closed {
        reason: ComposerClosed,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ComposerClosed {
    /// The group ended.
    Ended,
    /// An admin is ending it.
    Ending,
    /// The account asked to leave.
    Leaving,
    /// This device's copy is frozen until it joins again.
    RejoinRequired,
    Left,
    /// Removed, or the group is gone from this device.
    Inactive,
}

/// What MDK says of a chat, with whether it is an invitation not answered yet (`pending_confirmation`).
fn header(
    value: presentation::ConversationHeader,
    pending_confirmation: bool,
) -> ConversationHeader {
    let mut capabilities: ConversationCapabilities = value.capabilities.into();
    // A chat of two has the other person (MDK's `presentation_peer`); every other chat is a group's.
    capabilities.can_moderate = capabilities.is_self_admin && value.selected.peer_id.is_none();
    let lifecycle = lifecycle(value.lifecycle);
    let composer = composer(
        &capabilities,
        pending_confirmation,
        value.epoch.is_some(),
        lifecycle,
        value.disbanding,
        value.unrecoverable,
    );
    ConversationHeader {
        selected: value.selected.into(),
        member_count: value.member_count.map(count),
        archived: value.archived,
        epoch: value.epoch.map(U64Text),
        lifecycle,
        disbanding: value.disbanding,
        unrecoverable: value.unrecoverable,
        capabilities,
        composer,
        avatar_asset: value.avatar_asset.map(Into::into),
    }
}

/// White Noise: `ConversationViewModel.canSendMessages` and `inactiveGroupMessage` (whitenoise-ios).
fn composer(
    capabilities: &ConversationCapabilities,
    pending_confirmation: bool,
    live: bool,
    lifecycle: GroupLifecycleState,
    disbanding: bool,
    unrecoverable: bool,
) -> Composer {
    use ConversationParticipation as P;
    let participation = capabilities.participation;
    if pending_confirmation || participation == P::PendingInvitation {
        return Composer::Invitation;
    }
    if capabilities.can_send {
        return Composer::Open;
    }
    // Without the live state the lifecycle says nothing.
    let reason =
        if participation == P::Disbanded || (live && lifecycle == GroupLifecycleState::Disbanded) {
            ComposerClosed::Ended
        } else if disbanding {
            ComposerClosed::Ending
        } else if participation == P::Leaving {
            ComposerClosed::Leaving
        } else if unrecoverable {
            ComposerClosed::RejoinRequired
        } else if participation == P::Left {
            ComposerClosed::Left
        } else if participation == P::Active {
            return Composer::GettingReady;
        } else {
            ComposerClosed::Inactive
        };
    Composer::Closed { reason }
}

pub(crate) fn lifecycle(value: app::AppGroupLifecycleState) -> GroupLifecycleState {
    use app::AppGroupLifecycleState as Native;
    match value {
        Native::Stable => GroupLifecycleState::Stable,
        Native::PendingPublish => GroupLifecycleState::PendingPublish,
        Native::Merging => GroupLifecycleState::Merging,
        Native::Recovering => GroupLifecycleState::Recovering,
        Native::Unrecoverable => GroupLifecycleState::Unrecoverable,
        Native::Disbanded => GroupLifecycleState::Disbanded,
        Native::Reinitialized => GroupLifecycleState::Reinitialized,
    }
}

/// A person the window's messages refer to. Not a list of members.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConversationIdentity {
    pub account_id_hex: String,
    /// The name to show them under: what the account calls them, else MDK's (their profile's, this device's label for
    /// one of its accounts, or a made-up name).
    pub display_name: String,
    /// What the account calls them, which goes before what anybody else says of them.
    pub nickname: Option<String>,
    pub avatar: SelectedAvatar,
    pub has_cached_profile: bool,
    pub avatar_asset: Option<AvatarAsset>,
}
redact!(ConversationIdentity);

impl ConversationIdentity {
    /// MDK's identity, as the account calls them (`nickname`).
    pub fn named(value: presentation::ConversationIdentity, nickname: Option<String>) -> Self {
        Self {
            account_id_hex: value.account_id_hex,
            display_name: nickname.clone().unwrap_or(value.display_name),
            nickname,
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
    /// What a press on it under the bubble does (`conversation/mutations/press.rs`).
    pub press: ReactionPress,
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
        let presses: Vec<ReactionPress> =
            value.items.iter().map(|item| press(item, &value)).collect();
        Self {
            total_count: saturating_u32(value.total_count),
            total_kinds: saturating_u32(value.total_kinds),
            items: value
                .items
                .into_iter()
                .zip(presses)
                .map(|(item, press)| ConversationReaction {
                    emoji: item.emoji,
                    count: saturating_u32(item.count),
                    reactors: item.reactors,
                    viewer_reacted: item.viewer_reacted,
                    reaction_message_id_hex: item.reaction_message_id_hex,
                    press,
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

#[derive(Clone, Default, PartialEq, Eq, Serialize, Type)]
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
    /// What it is, by its type and its name.
    pub kind: MediaAttachmentKind,
}
redact!(SelectedMessageDraftAttachment);

impl From<app::SelectedMessageDraftAttachment> for SelectedMessageDraftAttachment {
    fn from(value: app::SelectedMessageDraftAttachment) -> Self {
        Self {
            kind: MediaAttachmentKind::classify(&value.media_type, Some(&value.file_name)),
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
    /// Names MDK's revision, which stays in Rust, as long as the account's scope is open. Another one means the draft
    /// changed. The numbers have no order.
    pub revision: U64Text,
    pub draft: Option<SelectedMessageDraftContent>,
}
redact!(SelectedMessageDraft);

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
#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConversationMessage {
    pub timeline: TimelineMessageRecord,
    pub references: ConversationMessageReferences,
    /// It travelled by radio. A received one MDK doesn't have yet is a row of the radio's own, with `kind` 9 and no
    /// `sourceMessageIdHex`; its relay copy replaces it under the same id, and keeps this.
    pub radio: Option<MessageRadio>,
    /// The row stands for a call that is over, drawn as this line (#997). Every other call signal is left out.
    pub call: Option<CallLine>,
    /// How many answers in its thread the window has. Counted from what is loaded, so it is too few while answers are
    /// not; a deleted answer stays in the thread and is not counted.
    pub replies: u32,
    /// It answers a message the window has in a thread, so it is shown in that thread and not in the conversation. One
    /// whose parent is not loaded is shown where it is, as the reply it also is.
    pub threaded: bool,
    /// The row is a media message of the account's on its way (`conversation/outgoing.rs`), until MDK's own row with
    /// its token takes its place: what only such a row has.
    pub outgoing: Option<OutgoingRow>,
    /// Its place in MDK's order, as text that sorts as the rows do, also those of other windows of the chat. Compare it;
    /// do not read it.
    pub order_key: String,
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
    /// A page timed out and may still come: no other is asked for until this is false again.
    pub awaiting_page: bool,
    /// The window was opened for a message that is gone, and is at the latest ones instead.
    pub target_gone: bool,
}
redact!(ConversationWindowUpdate);

/// What a row is shown with, beside its timeline record: its references, its radio fields, its call line, whether the
/// quote it has is of somebody blocked, and is left out, its place in the threads (`replies`, `threaded`), and whether
/// its poll closed since MDK read it, what it has as a message on its way, and the account's vote on its way.
type Shown = (
    presentation::ConversationMessageReferences,
    Option<MessageRadio>,
    Option<CallLine>,
    bool,
    (u32, bool),
    bool,
    Option<OutgoingRow>,
    Option<Delivery>,
    Option<Vec<String>>,
);

/// Where a row of a window comes from: MDK's page or the radio, in their order, then the messages on their way.
#[derive(Clone, Copy)]
enum Placed {
    Slot(Slot),
    Outgoing(usize),
}

/// What the account has on its way, as a window lays it over MDK's rows.
#[derive(Default)]
pub struct OnItsWay {
    /// Its media messages, at the end of a window that has the newest rows, in the order they were sent in, until MDK has
    /// a row with their token.
    pub outgoing: Vec<Outgoing>,
    /// A row of MDK's that is tried again shows as these have it.
    pub retries: Arc<Retries>,
    /// And its edits, deletions and reactions as these have them.
    pub pending: Arc<PendingActions>,
}

/// What a window's front end has. Every snapshot is given to it once, in order.
#[derive(Default)]
pub struct ConversationDiff {
    cache: ConversionCache,
    references: HashMap<String, Shown>,
    identities: BTreeMap<String, ConversationIdentity>,
    drafts: DraftRevisions,
    /// MDK's rows around each radio row of the last update.
    neighbors: HashMap<String, Neighbors>,
    polls: PollClock,
    /// The account that reads the window: its messages on their way are its own.
    own: String,
    /// The messages on their way it showed, until it has MDK's rows of them.
    awaiting: Awaiting,
}

impl ConversationDiff {
    /// `drafts` gets the revisions of the drafts this sends. `own` is the account that reads the window.
    pub fn new(drafts: DraftRevisions, own: String) -> Self {
        Self {
            drafts,
            cache: ConversionCache::for_account(Some(own.clone())),
            own,
            ..Self::default()
        }
    }

    pub fn update(
        &mut self,
        snapshot: app::ConversationWindowSnapshot,
    ) -> ConversationWindowUpdate {
        self.update_with(
            snapshot,
            &ChatOverlay::default(),
            &Withheld::default(),
            &BTreeMap::new(),
            &OnItsWay::default(),
        )
    }

    /// MDK's rows of the chat with the radio's laid over them (`radio`): a received radio message MDK doesn't have yet
    /// is a row between MDK's by its sender's time, and counts as unread until the user sees it or MDK's read state
    /// passes it. What the account does not see (`withheld`) is left out: a message it deleted for itself, and those of
    /// the people it blocked, whose words an answer to them does not quote either. People are named by what the account
    /// calls them first (`names`, by their id in lowercase). What the account has on its way shows as `OnItsWay` says.
    pub fn update_with(
        &mut self,
        snapshot: app::ConversationWindowSnapshot,
        radio: &ChatOverlay,
        withheld: &Withheld,
        names: &BTreeMap<String, String>,
        mine: &OnItsWay,
    ) -> ConversationWindowUpdate {
        let OnItsWay {
            outgoing,
            retries,
            pending,
        } = mine;
        let kept;
        let radio = if radio
            .rows
            .iter()
            .any(|row| withheld.hides(&row.chat_id, &row.id, &row.sender))
        {
            kept = ChatOverlay {
                marks: radio.marks.clone(),
                rows: radio
                    .rows
                    .iter()
                    .filter(|row| !withheld.hides(&row.chat_id, &row.id, &row.sender))
                    .cloned()
                    .collect(),
            };
            &kept
        } else {
            radio
        };
        let page = snapshot.page.page();
        // Call signals are no rows of the chat (docs/calls.md): MDK keeps them as custom events, which it shows. A call
        // that is over is one line, at its first `call.end` or `call.reject` (#997).
        let mut call_lines = crate::calls::line::call_lines(
            page.messages
                .iter()
                .enumerate()
                .filter(|(_, message)| crate::calls::is_call_signal(message.kind))
                .map(|(index, message)| SignalRow {
                    index,
                    sender: &message.sender,
                    content: &message.plaintext,
                }),
        );
        // Nor are invite tokens (docs/invite-protocol.md, section 7), on either side.
        let visible: Vec<usize> = (0..page.messages.len())
            .filter(|&index| {
                let message = &page.messages[index];
                let kind = message.kind;
                !crate::invites::is_token_message(kind)
                    && (!crate::calls::is_call_signal(kind) || call_lines.contains_key(&index))
                    && !withheld.hides(
                        &message.group_id_hex,
                        &message.message_id_hex,
                        &message.sender,
                    )
            })
            .collect();
        let times: Vec<u64> = visible
            .iter()
            .map(|&index| page.messages[index].timeline_at)
            .collect();
        let slots = place(
            &times,
            page.has_more_before,
            page.has_more_after,
            &radio.rows,
        );
        let ids: Vec<&str> = visible
            .iter()
            .map(|&index| page.messages[index].message_id_hex.as_str())
            .collect();
        self.neighbors = neighbors(&slots, &ids, &radio.rows);
        let replies = replies(visible.iter().map(|&index| &page.messages[index]));
        let loaded: HashSet<&str> = ids.iter().copied().collect();
        let identities = snapshot.presentation.identities;
        let mut native_references: Vec<Option<presentation::ConversationMessageReferences>> =
            snapshot
                .presentation
                .messages
                .into_iter()
                .map(Some)
                .collect();
        let mut before = std::mem::take(&mut self.references);
        let mut order = Vec::with_capacity(slots.len());
        let mut upserts = Vec::new();
        let mut polls = Vec::new();
        let mut native_index = HashMap::with_capacity(page.messages.len());
        let claimed: HashSet<&str> = page
            .messages
            .iter()
            .filter_map(|message| message.client_token.as_deref())
            .collect();
        let on_the_way = self
            .awaiting
            .shown(outgoing, &claimed, !page.has_more_after)
            .into_iter()
            .map(Placed::Outgoing);
        let placed: Vec<Placed> = slots
            .iter()
            .copied()
            .map(Placed::Slot)
            .chain(on_the_way)
            .collect();
        let by_id: HashMap<&str, &app::TimelineMessageRecord> = visible
            .iter()
            .map(|&index| {
                (
                    page.messages[index].message_id_hex.as_str(),
                    &page.messages[index],
                )
            })
            .collect();
        for placed in placed {
            let mut on_its_way = None;
            let mut vote = None;
            let (row, trusted, references, call) = match placed {
                Placed::Outgoing(index) => {
                    let item = &outgoing[index];
                    let target = item
                        .media
                        .reply_to_message_id_hex
                        .as_deref()
                        .and_then(|id| by_id.get(id).copied());
                    let Some(row) = item.record(&self.own, target) else {
                        continue;
                    };
                    let references = item.references(&self.own, target, &identities);
                    on_its_way = Some(item.row());
                    (Cow::Owned(row), false, references, None)
                }
                Placed::Slot(Slot::Native(position)) => {
                    let index = visible[position];
                    native_index.insert(index, order.len());
                    let Some(mut references) =
                        native_references.get_mut(index).and_then(Option::take)
                    else {
                        continue;
                    };
                    let trusted = snapshot.page.authenticated_system_content(index).is_some();
                    let call = call_lines.remove(&index);
                    // What the account did and the row does not show yet (conversation/mutations/pending.rs).
                    let row = pending
                        .applied(&page.messages[index], &mut references, &self.own)
                        .map_or(Cow::Borrowed(&page.messages[index]), Cow::Owned);
                    vote = pending.vote_of(&row.message_id_hex);
                    (row, trusted, references, call)
                }
                Placed::Slot(Slot::Radio(index)) => {
                    let radio_row = &radio.rows[index];
                    let Some(row) = radio_record(radio_row) else {
                        continue;
                    };
                    let references = radio_references(radio_row, &identities);
                    (Cow::Owned(row), false, references, None)
                }
            };
            let (timeline, changed) = self.cache.row(&row, trusted);
            let id = row.message_id_hex.clone();
            let mark = radio.mark(&id);
            // An answer to somebody blocked stays, without their words: MDK reads the quote from the rows it shows, which
            // are not theirs, so it has none once it has read the block. Until then the radio's change of the block
            // list may come first.
            let unquoted = timeline
                .reply_preview
                .as_ref()
                .is_some_and(|quote| withheld.blocks(&quote.sender));
            let threaded = row
                .thread
                .as_ref()
                .is_some_and(|thread| loaded.contains(thread.parent_message_id_hex.as_str()));
            let thread = (replies.get(id.as_str()).copied().unwrap_or(0), threaded);
            let closed = timeline
                .poll
                .as_ref()
                .is_some_and(|poll| self.polls.closed(poll));
            if !closed && let Some(poll) = &timeline.poll {
                polls.push(poll.clone());
            }
            // A row of MDK's that is tried again shows as the retry has it (conversation/messages/retry.rs).
            let retried = on_its_way
                .is_none()
                .then(|| retries.shown(&id, timeline.delivery))
                .flatten();
            // A poll that closed takes no vote.
            let vote = vote.filter(|_| !closed);
            let shown = (
                references, mark, call, unquoted, thread, closed, on_its_way, retried, vote,
            );
            let known = before.remove(&id);
            if changed || known.as_ref() != Some(&shown) {
                let mut timeline = timeline.clone();
                if unquoted {
                    timeline.reply_preview = None;
                }
                if let Some(poll) = timeline.poll.as_mut().filter(|_| closed) {
                    poll.open = false;
                    timeline.actions.vote = false;
                }
                if let Some(poll) = timeline.poll.as_mut() {
                    poll.pending_selection.clone_from(&shown.8);
                }
                if let Some(outgoing) = &shown.6 {
                    timeline.media = outgoing.media();
                }
                if let Some(delivery) = shown.7 {
                    timeline.delivery = delivery;
                    timeline.actions = actions_of(&timeline);
                    // What is tried again has left this device: it is no longer discarded unseen.
                    if timeline.actions.delete == Deletion::Discard {
                        timeline.actions.delete = Deletion::Own;
                    }
                }
                upserts.push(ConversationMessage {
                    order_key: super::read_marker::OrderKey::of(&timeline).text(),
                    timeline,
                    references: shown.0.clone().into(),
                    radio: shown.1.clone(),
                    call: shown.2.clone(),
                    replies: thread.0,
                    threaded: thread.1,
                    outgoing: shown.6.clone(),
                });
            }
            order.push(id.clone());
            self.references.insert(id, shown);
        }
        self.polls.set_next(&polls);
        let mut removed: Vec<String> = before.into_keys().collect();
        removed.sort_unstable();
        self.cache
            .retain(&order.iter().map(String::as_str).collect::<HashSet<_>>());

        let identities: BTreeMap<String, ConversationIdentity> = identities
            .into_iter()
            .map(|(id, identity)| {
                let nickname = names.get(&id.to_lowercase()).cloned();
                (id, ConversationIdentity::named(identity, nickname))
            })
            .collect();
        let identities_removed = self
            .identities
            .keys()
            .filter(|id| !identities.contains_key(*id))
            .cloned()
            .collect();
        let identity_upserts = identities
            .iter()
            .filter(|(id, identity)| self.identities.get(*id) != Some(*identity))
            .map(|(_, identity)| identity.clone())
            .collect();
        self.identities = identities;

        let mut read_state: ConversationOpenReadState = snapshot.read_state.into();
        let unread: Vec<_> = radio.unread(read_state.last_read_timeline_at).collect();
        if let Some(first) = unread.first() {
            read_state.unread_count = read_state
                .unread_count
                .saturating_add(saturating_u32(unread.len()));
            read_state
                .first_unread_message_id_hex
                .get_or_insert_with(|| first.id.clone());
        }
        let mut anchor: ConversationAnchorOutcome = snapshot.anchor.into();
        // MDK's index is in its own rows.
        anchor.index = anchor
            .index
            .and_then(|index| native_index.get(&(index as usize)))
            .map(|index| saturating_u32(*index));
        if anchor.kind == ConversationAnchorKind::Empty && !order.is_empty() {
            // Only radio rows: the window follows the latest.
            anchor = ConversationAnchorOutcome {
                kind: ConversationAnchorKind::Latest,
                index: Some(saturating_u32(order.len() - 1)),
            };
        }

        ConversationWindowUpdate {
            revision: snapshot.revision.into(),
            header: header(snapshot.presentation.header, snapshot.pending_confirmation),
            order,
            upserts,
            removed,
            identity_upserts,
            identities_removed,
            read_state,
            draft: self.drafts.selected(snapshot.draft),
            pending_confirmation: snapshot.pending_confirmation,
            anchor,
            has_more_before: page.has_more_before,
            has_more_after: page.has_more_after,
            awaiting_page: false,
            target_gone: false,
        }
    }

    /// MDK's rows around each radio row of the last update.
    pub fn neighbors(&self) -> &HashMap<String, Neighbors> {
        &self.neighbors
    }

    /// When the polls it shows close. The window's source follows it, to be converted again then.
    pub fn polls(&self) -> &PollClock {
        &self.polls
    }

    /// Reads its polls against `clock`.
    #[must_use]
    pub fn with_clock(mut self, clock: PollClock) -> Self {
        self.polls = clock;
        self
    }
}

/// How many answers each message has in its thread, by its id, of `rows`. A deleted answer, another's or one's own,
/// stays in the thread and is not counted: threads.odin leaves the loop for a deleted record before it counts.
fn replies<'a>(
    rows: impl Iterator<Item = &'a app::TimelineMessageRecord>,
) -> HashMap<&'a str, u32> {
    let mut counts = HashMap::new();
    for row in rows.filter(|row| !row.deleted) {
        if let Some(thread) = &row.thread {
            *counts
                .entry(thread.parent_message_id_hex.as_str())
                .or_insert(0) += 1;
        }
    }
    counts
}

/// A received radio message as a row of MDK's: a plain text (kind 9) without tags, at its sender's time, that no relay
/// has carried.
fn radio_record(row: &RadioRow) -> Option<app::TimelineMessageRecord> {
    let record = serde_json::from_value(serde_json::json!({
        "message_id_hex": row.id,
        "direction": "received",
        "group_id_hex": row.chat_id,
        "sender": row.sender,
        "plaintext": row.text,
        "kind": MARMOT_APP_EVENT_KIND_CHAT,
        "tags": [],
        "timeline_at": row.timeline_at(),
        "received_at": row.kept_at / 1000,
        "reactions": { "by_emoji": {}, "user_reactions": [] },
        "deleted": false,
    }));
    record
        .inspect_err(|error| log::warn!("a radio message has no row: {error}"))
        .ok()
}

/// What a radio row refers to: its sender, when the window knows them.
fn radio_references(
    row: &RadioRow,
    identities: &BTreeMap<String, presentation::ConversationIdentity>,
) -> presentation::ConversationMessageReferences {
    presentation::ConversationMessageReferences {
        message_id_hex: row.id.clone(),
        sender: identities
            .contains_key(&row.sender)
            .then(|| row.sender.clone()),
        reply_author: None,
        mentions: Vec::new(),
        mentions_truncated: false,
        mentions_viewer: false,
        reply_mentions: Vec::new(),
        reply_mentions_truncated: false,
        system: None,
        reactions: presentation::ConversationReactions {
            total_count: 0,
            total_kinds: 0,
            items: Vec::new(),
            omitted_kinds: 0,
        },
    }
}

/// What an open window's commands need.
#[derive(Clone)]
pub struct ConversationCommands {
    pub window: app::ConversationWindowHandle,
    pub generation: String,
    /// What the reader asks of it, one at a time.
    pub navigator: std::sync::Arc<super::navigation::Navigator>,
    /// The radio rows laid over the window, if any.
    pub radio: Option<RadioOverlay>,
}

impl ConversationCommands {
    /// The message a command names, in MDK's terms: for a radio row MDK doesn't have, the row of MDK's next to it.
    pub fn native_id(&self, id: String) -> String {
        match &self.radio {
            Some(radio) => radio.native_id(id),
            None => id,
        }
    }

    /// The revision of this window with `sequence`, in MDK's form.
    pub fn revision(&self, sequence: u64) -> app::ConversationWindowRevision {
        app::ConversationWindowRevision {
            generation: self.generation.clone(),
            sequence,
        }
    }
}

#[cfg(test)]
#[path = "window_tests.rs"]
mod tests;
