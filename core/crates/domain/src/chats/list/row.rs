// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/chat_list.rs, presentation.rs,
// avatar.rs, and the parts of timeline.rs, sticker.rs and group.rs that a chat row contains.
//! One chat in the list. Names and fields are those of MarmotKit's `…Ffi` records.

use cgka_traits::app_event::MARMOT_APP_EVENT_KIND_CHAT;
use marmot_app as app;
use serde::{Deserialize, Serialize};
use specta::Type;

use super::{
    offer::RowOffer,
    query::into_native,
    saying::{
        ChatTitle, RowBadge, RowNames, RowSaying, RowStatus, badge_of, saying_of, status_of,
        title_of,
    },
};
use crate::ipc::{SelfMembership, U64Text, from_native, redact};
use crate::radio::{
    overlay::{RadioRow, RowRadio},
    view::MessageRadio,
};

/// A count that is only shown.
fn count(value: u64) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

/// Unix milliseconds. JavaScript counts them exactly.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(transparent)]
#[specta(transparent)]
pub struct EpochMs(#[specta(type = u32)] pub i64);

into_native! {
    ChatListAttachmentKind { Photo, Video, Audio, File, Mixed }
}

from_native! {
    ChatListMessageDeliveryState from app::ChatListMessageDeliveryState {
        NotApplicable,
        Pending,
        /// Published by this device. Not a receipt of the recipient.
        Delivered,
        Failed,
    }
}

from_native! {
    ChatConversationKind from app::ChatConversationKind { Unknown, Direct, Group }
}

from_native! {
    /// Who deleted a message. Means something only for a deleted one.
    DeletionSource from app::DeletionSource { Unknown, Author, Admin }
}

from_native! {
    GroupSystemEventProvenance from app::GroupSystemEventProvenance {
        AuthenticatedGroupState,
        /// A member's claim: not an authenticated change of the group.
        MemberAuthored,
    }
}

from_native! {
    GroupLifecycleState from cgka_traits::GroupLifecycleState {
        Stable,
        PendingPublish,
        Merging,
        Recovering,
        Unrecoverable,
        Disbanded,
        Reinitialized,
    }
}

from_native! {
    DisbandFailureReason from app::AppDisbandFailureReason { NoLongerAdmin, NoLongerMember }
}

from_native! {
    PresentationSource from app::PresentationSource {
        Group,
        PeerProfile,
        PeerFallback,
        GroupFallback,
        UnknownFallback,
    }
}

from_native! {
    PresentationResolution from app::PresentationResolution { Cached, LastKnown, Fallback }
}

from_native! {
    AvatarAvailability from app::AvatarAvailability { Missing, Ready, Stale, Invalidated }
}

from_native! {
    AvatarAcquisitionState from app::AvatarAcquisitionState {
        Idle,
        Queued,
        Fetching,
        RetryScheduled,
        Blocked,
        HeldForBlockedAccount,
        HeldForPolicy,
    }
}

/// A group's encrypted picture. Its keys stay in Rust: the front end gets pictures through `avatarAsset`.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatListAvatar {
    pub image_hash_hex: String,
    pub media_type: Option<String>,
}
redact!(ChatListAvatar);

impl From<app::ChatListAvatar> for ChatListAvatar {
    fn from(value: app::ChatListAvatar) -> Self {
        Self {
            image_hash_hex: value.image_hash_hex,
            media_type: value.media_type,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StickerRef {
    pub pack_coordinate: String,
    pub shortcode: String,
    pub plaintext_sha256: String,
}
redact!(StickerRef);

/// For the sticker commands, which send one. It is here, beside the type, since only the crate of one of the two types
/// may write it.
impl From<StickerRef> for app::AppStickerRef {
    fn from(value: StickerRef) -> Self {
        Self {
            pack_coordinate: value.pack_coordinate,
            shortcode: value.shortcode,
            plaintext_sha256: value.plaintext_sha256,
        }
    }
}

/// The sticker a row presents. A deleted row keeps its tags, so that a withdrawal can be undone, and shows none of them.
fn presented_sticker_ref(kind: u64, tags: &[Vec<String>], deleted: bool) -> Option<StickerRef> {
    if deleted {
        return None;
    }
    app::sticker_ref_from_tags(kind, tags).map(|value| StickerRef {
        pack_coordinate: value.pack_coordinate,
        shortcode: value.shortcode,
        plaintext_sha256: value.plaintext_sha256,
    })
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupSystemEvent {
    pub provenance: GroupSystemEventProvenance,
    pub actor_display_name: Option<String>,
    pub subject_display_name: Option<String>,
    pub system_type: String,
    /// A fallback. Say it from `systemType` and the fields instead, so it can be translated and say "you".
    pub text: String,
    pub actor_account_id_hex: Option<String>,
    pub subject_account_id_hex: Option<String>,
    pub name: Option<String>,
    pub old_name: Option<String>,
    /// Seconds; 0 is off.
    #[specta(type = Option<u32>)]
    pub old_retention_seconds: Option<u64>,
    /// Seconds; 0 is off.
    #[specta(type = Option<u32>)]
    pub new_retention_seconds: Option<u64>,
}
redact!(GroupSystemEvent);

impl From<app::AppGroupSystemEvent> for GroupSystemEvent {
    fn from(mut value: app::AppGroupSystemEvent) -> Self {
        if value.provenance == app::GroupSystemEventProvenance::MemberAuthored {
            value.actor_account_id_hex = None;
            value.subject_account_id_hex = None;
            value.actor_display_name = None;
            value.subject_display_name = None;
        }
        Self {
            provenance: value.provenance.into(),
            actor_display_name: value.actor_display_name,
            subject_display_name: value.subject_display_name,
            system_type: value.system_type,
            text: value.text,
            actor_account_id_hex: value.actor_account_id_hex,
            subject_account_id_hex: value.subject_account_id_hex,
            name: value.name,
            old_name: value.old_name,
            old_retention_seconds: value.old_retention_seconds,
            new_retention_seconds: value.new_retention_seconds,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatListMessagePreview {
    pub group_system: Option<GroupSystemEvent>,
    pub message_id_hex: String,
    pub sender: String,
    pub sender_display_name: Option<String>,
    /// As it was written, so with Markdown in a chat message.
    pub plaintext: String,
    #[specta(type = u32)]
    pub kind: u64,
    pub sticker: Option<StickerRef>,
    #[specta(type = u32)]
    pub timeline_at: u64,
    /// Unknown when absent; 0 is off.
    #[specta(type = Option<u32>)]
    pub retention_seconds: Option<u64>,
    /// When the preview must no longer be shown. Do not work it out from anything else.
    #[specta(type = Option<u32>)]
    pub retention_expires_at: Option<u64>,
    pub deleted: bool,
    pub deletion_source: DeletionSource,
    pub attachment_kind: Option<ChatListAttachmentKind>,
    pub attachment_count: u32,
    pub delivery_state: ChatListMessageDeliveryState,
    /// The message travelled by radio. A received one MDK doesn't have yet is shown until its relay copy comes.
    pub radio: Option<MessageRadio>,
}
redact!(ChatListMessagePreview);

impl ChatListMessagePreview {
    /// A received radio message MDK doesn't have yet, with its radio fields.
    pub fn radio_row(row: &RadioRow, radio: Option<MessageRadio>) -> Self {
        Self {
            group_system: None,
            message_id_hex: row.id.clone(),
            sender: row.sender.clone(),
            sender_display_name: None,
            plaintext: row.text.clone(),
            kind: MARMOT_APP_EVENT_KIND_CHAT,
            sticker: None,
            timeline_at: row.timeline_at(),
            retention_seconds: None,
            retention_expires_at: None,
            deleted: false,
            deletion_source: DeletionSource::Unknown,
            attachment_kind: None,
            attachment_count: 0,
            delivery_state: ChatListMessageDeliveryState::NotApplicable,
            radio,
        }
    }
}

impl From<app::ChatListMessagePreview> for ChatListMessagePreview {
    fn from(value: app::ChatListMessagePreview) -> Self {
        let sticker = presented_sticker_ref(value.kind, &value.tags, value.deleted);
        Self {
            group_system: value.group_system.map(Into::into),
            message_id_hex: value.message_id_hex,
            sender: value.sender,
            sender_display_name: value.sender_display_name,
            plaintext: value.plaintext,
            kind: value.kind,
            sticker,
            timeline_at: value.timeline_at,
            retention_seconds: value.retention_seconds,
            retention_expires_at: value.retention_expires_at,
            deleted: value.deleted,
            deletion_source: value.deletion_source.into(),
            attachment_kind: value.attachment_kind.map(Into::into),
            attachment_count: value.attachment_count,
            delivery_state: value.delivery_state.into(),
            radio: None,
        }
    }
}

/// What became of this account's request to end the group.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DisbandRequest {
    Pending {
        #[specta(type = u32)]
        requested_at_ms: u64,
    },
    Failed {
        #[specta(type = u32)]
        requested_at_ms: u64,
        reason: DisbandFailureReason,
    },
}

impl From<app::AppDisbandRequest> for DisbandRequest {
    fn from(value: app::AppDisbandRequest) -> Self {
        match value {
            app::AppDisbandRequest::Pending { requested_at_ms } => {
                Self::Pending { requested_at_ms }
            }
            app::AppDisbandRequest::Failed {
                requested_at_ms,
                reason,
            } => Self::Failed {
                requested_at_ms,
                reason: reason.into(),
            },
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatListRow {
    pub group_id_hex: String,
    pub pinned: bool,
    pub pinned_position: Option<u32>,
    pub archived: bool,
    pub pending_confirmation: bool,
    pub lifecycle_state: GroupLifecycleState,
    /// The group is ending, here or at another admin's: no composer.
    pub disbanding: bool,
    pub disband_request: Option<DisbandRequest>,
    pub title: String,
    pub group_name: String,
    pub avatar_url: Option<String>,
    pub avatar: Option<ChatListAvatar>,
    pub last_message: Option<ChatListMessagePreview>,
    pub unread_count: u32,
    pub has_unread: bool,
    /// The user's own reminder, independent of unread messages.
    pub manually_marked_unread: bool,
    pub unread_mention_count: u32,
    pub unread_mention: bool,
    pub first_unread_message_id_hex: Option<String>,
    pub last_read_message_id_hex: Option<String>,
    #[specta(type = Option<u32>)]
    pub last_read_timeline_at: Option<u64>,
    #[specta(type = u32)]
    pub conversation_created_at: u64,
    #[specta(type = u32)]
    pub activity_sort_at: u64,
    #[specta(type = u32)]
    pub updated_at: u64,
    pub self_membership: SelfMembership,
    pub conversation_kind: ChatConversationKind,
    /// MDK's mute. Not the same as a notification mode such as "mentions only".
    pub muted: bool,
    /// Absent while `muted`: until the user unmutes it.
    pub muted_until_ms: Option<EpochMs>,
    /// This account asked to leave and that has not resolved. Show the chat as leaving and do not offer Leave again. It
    /// says nothing about `selfMembership`, which is `left` as soon as the request was published.
    pub leave_request_pending: bool,
    #[specta(type = Option<u32>)]
    pub leave_requested_at_ms: Option<u64>,
    /// This account is the last admin, so the leave cannot finish until the user cancels it.
    pub leave_blocked: bool,
}
redact!(ChatListRow);

impl From<app::ChatListRow> for ChatListRow {
    fn from(value: app::ChatListRow) -> Self {
        Self {
            group_id_hex: value.group_id_hex,
            pinned: value.pinned,
            pinned_position: value.pinned_position,
            archived: value.archived,
            pending_confirmation: value.pending_confirmation,
            lifecycle_state: value.lifecycle_state.into(),
            disbanding: value.disbanding,
            disband_request: value
                .disband_request
                .map(app::AppDisbandRequest::from)
                .map(Into::into),
            title: value.title,
            group_name: value.group_name,
            avatar_url: value.avatar_url,
            avatar: value.avatar.map(Into::into),
            last_message: value.last_message.map(Into::into),
            unread_count: count(value.unread_count),
            has_unread: value.has_unread,
            manually_marked_unread: value.manually_marked_unread,
            unread_mention_count: count(value.unread_mention_count),
            unread_mention: value.has_unread_mention,
            first_unread_message_id_hex: value.first_unread_message_id_hex,
            last_read_message_id_hex: value.last_read_message_id_hex,
            last_read_timeline_at: value.last_read_timeline_at,
            conversation_created_at: value.conversation_created_at,
            activity_sort_at: value.activity_sort_at,
            updated_at: value.updated_at,
            self_membership: value.self_membership.into(),
            conversation_kind: value.conversation_kind.into(),
            muted: value.muted,
            muted_until_ms: value.muted_until_ms.map(EpochMs),
            leave_request_pending: value.leave_requested_at_ms.is_some(),
            leave_requested_at_ms: value.leave_requested_at_ms,
            leave_blocked: value.leave_blocked,
        }
    }
}

/// A title. The screens translate the ones that are not `literal`.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PresentationText {
    Literal { text: String },
    UnnamedGroup { member_count: Option<u32> },
    UnavailableConversation,
}
redact!(PresentationText);

impl From<app::PresentationText> for PresentationText {
    fn from(value: app::PresentationText) -> Self {
        match value {
            app::PresentationText::Literal(text) => Self::Literal { text },
            app::PresentationText::UnnamedGroup { member_count } => Self::UnnamedGroup {
                member_count: member_count.map(count),
            },
            app::PresentationText::UnavailableConversation => Self::UnavailableConversation,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SelectedAvatar {
    /// Where it came from. Never loaded by the web view: that would tell the server who looks.
    RemoteImage { url: String, cache_key: String },
    EncryptedGroupImage {
        image: ChatListAvatar,
        cache_key: String,
    },
    Placeholder {
        stable_seed: String,
        source: PresentationSource,
    },
}
redact!(SelectedAvatar);

impl From<app::SelectedAvatar> for SelectedAvatar {
    fn from(value: app::SelectedAvatar) -> Self {
        match value {
            app::SelectedAvatar::RemoteImage { url, cache_key } => {
                Self::RemoteImage { url, cache_key }
            }
            app::SelectedAvatar::EncryptedGroupImage { image, cache_key } => {
                Self::EncryptedGroupImage {
                    image: image.into(),
                    cache_key,
                }
            }
            app::SelectedAvatar::Placeholder {
                stable_seed,
                source,
            } => Self::Placeholder {
                stable_seed,
                source: source.into(),
            },
        }
    }
}

/// The title and picture MDK selected for a chat.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConversationPresentation {
    pub title: PresentationText,
    pub avatar: SelectedAvatar,
    pub title_source: PresentationSource,
    pub avatar_source: PresentationSource,
    /// The other person of a direct chat.
    pub peer_id: Option<String>,
    pub resolution: PresentationResolution,
}
redact!(ConversationPresentation);

impl From<app::ConversationPresentation> for ConversationPresentation {
    fn from(value: app::ConversationPresentation) -> Self {
        Self {
            title: value.title.into(),
            avatar: value.avatar.into(),
            title_source: value.title_source.into(),
            avatar_source: value.avatar_source.into(),
            peer_id: value.peer_id,
            resolution: value.resolution.into(),
        }
    }
}

/// Which preview the row shows. `message` is the row's own `lastMessage`.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SelectedChatPreview {
    Draft { draft: ChatListDraftPreview },
    Message,
    Invitation,
    Empty,
}
redact!(SelectedChatPreview);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatListDraftPreview {
    pub text: String,
    pub text_truncated: bool,
    pub attachment_count: u32,
    pub attachment_kind: Option<ChatListAttachmentKind>,
}
redact!(ChatListDraftPreview);

impl From<app::SelectedChatPreview> for SelectedChatPreview {
    fn from(value: app::SelectedChatPreview) -> Self {
        match value {
            app::SelectedChatPreview::Draft(draft) => Self::Draft {
                draft: ChatListDraftPreview {
                    text: draft.text,
                    text_truncated: draft.text_truncated,
                    attachment_count: count(draft.attachment_count),
                    attachment_kind: draft.attachment_kind.map(Into::into),
                },
            },
            app::SelectedChatPreview::Message => Self::Message,
            app::SelectedChatPreview::Invitation => Self::Invitation,
            app::SelectedChatPreview::Empty => Self::Empty,
        }
    }
}

/// What a row's menu and gestures offer. Leaving still asks MDK first whether it may.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatListRowActions {
    pub can_mark_read: bool,
    pub can_mark_unread: bool,
    pub can_pin: bool,
    pub can_unpin: bool,
    pub can_mute: bool,
    pub can_unmute: bool,
    pub can_archive: bool,
    pub can_restore: bool,
    pub can_start_leave: bool,
    pub can_delete_local: bool,
}

impl From<app::ChatListRowActions> for ChatListRowActions {
    fn from(value: app::ChatListRowActions) -> Self {
        Self {
            can_mark_read: value.can_mark_read,
            can_mark_unread: value.can_mark_unread,
            can_pin: value.can_pin,
            can_unpin: value.can_unpin,
            can_mute: value.can_mute,
            can_unmute: value.can_unmute,
            can_archive: value.can_archive,
            can_restore: value.can_restore,
            can_start_leave: value.can_start_leave,
            can_delete_local: value.can_delete_local,
        }
    }
}

/// A picture MDK keeps. `reference` names the bytes; read them again when `contentRevision` moves.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AvatarAsset {
    pub target: String,
    pub reference: Option<String>,
    pub availability: AvatarAvailability,
    pub acquisition: Option<AvatarAcquisitionState>,
    pub content_revision: U64Text,
    pub byte_count: u32,
}
redact!(AvatarAsset);

impl From<app::AvatarAssetPresentation> for AvatarAsset {
    fn from(value: app::AvatarAssetPresentation) -> Self {
        Self {
            target: value.target.to_opaque(),
            reference: value.reference.map(|reference| reference.to_opaque()),
            availability: value.status.availability.into(),
            acquisition: value.acquisition.map(Into::into),
            content_revision: U64Text(value.status.content_revision),
            byte_count: count(value.status.byte_count),
        }
    }
}

/// A chat as the list draws it.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PresentedChatRow {
    pub preview: SelectedChatPreview,
    pub actions: ChatListRowActions,
    pub row: ChatListRow,
    pub presentation: ConversationPresentation,
    pub avatar_asset: Option<AvatarAsset>,
    /// The account's note to self (#395, `notes.rs`): a group of that name with the account alone in it.
    pub note_to_self: bool,
    /// What the row's swipes and menu offer, in order (`offer.rs`).
    pub offer: RowOffer,
    /// What the row is called (`saying.rs`).
    pub title: ChatTitle,
    /// The state beside the title.
    pub status: Option<RowStatus>,
    pub badge: Option<RowBadge>,
    /// What the preview says.
    pub saying: RowSaying,
    /// When the last message may no longer be shown: from then on the preview says it expired and the row shows no time.
    pub expires_at_ms: Option<EpochMs>,
}
redact!(PresentedChatRow);

impl From<app::PresentedChatRow> for PresentedChatRow {
    /// As nobody in particular is shown it: see [`PresentedChatRow::shown`].
    fn from(value: app::PresentedChatRow) -> Self {
        let mut row = Self {
            preview: value.preview.into(),
            actions: value.actions.into(),
            row: value.row.into(),
            presentation: value.presentation.into(),
            avatar_asset: value.avatar_asset.map(Into::into),
            note_to_self: false,
            offer: RowOffer::default(),
            title: ChatTitle::Unavailable,
            status: None,
            badge: None,
            saying: RowSaying::Empty,
            expires_at_ms: None,
        };
        row.derive(&RowNames::default());
        row
    }
}

impl ChatListRow {
    /// MDK's row with the radio's messages laid over it (#1030): a received radio message newer than MDK's last one is
    /// the preview, every message that travelled by radio keeps its mark, and the radio rows the user hasn't seen count
    /// as unread.
    pub fn with_radio(&mut self, radio: &RowRadio) {
        if let Some(row) = &radio.last {
            self.last_message = Some(ChatListMessagePreview::radio_row(row, radio.mark.clone()));
        } else if let Some(last) = self.last_message.as_mut() {
            last.radio.clone_from(&radio.mark);
        }
        if let Some(first) = &radio.first_unread {
            self.unread_count = self.unread_count.saturating_add(radio.unread);
            self.has_unread = true;
            self.first_unread_message_id_hex
                .get_or_insert_with(|| first.clone());
        }
    }

    /// MDK's last message: its id and `timeline_at`.
    pub fn last_message_at(&self) -> Option<(&str, u64)> {
        self.last_message
            .as_ref()
            .map(|last| (last.message_id_hex.as_str(), last.timeline_at))
    }
}

impl PresentedChatRow {
    /// MDK's row as the account is shown it: the radio's messages laid over it (#1030), marked when it is the account's
    /// note to self (#395), and named as the account names people.
    pub fn shown(
        native: app::PresentedChatRow,
        radio: &RowRadio,
        note_to_self: bool,
        names: &RowNames,
    ) -> Self {
        let mut row = Self::from(native);
        row.with_radio(radio);
        row.note_to_self = note_to_self;
        row.derive(names);
        row
    }

    /// [`ChatListRow::with_radio`], and the preview shows the radio's message, or the draft over it.
    fn with_radio(&mut self, radio: &RowRadio) {
        self.row.with_radio(radio);
        if radio.last.is_some() && self.preview == SelectedChatPreview::Empty {
            self.preview = SelectedChatPreview::Message;
        }
        if radio.unread > 0 {
            self.actions.can_mark_read = true;
        }
    }

    /// What the row offers and says, from the rest.
    fn derive(&mut self, names: &RowNames) {
        self.offer = RowOffer::of(&self.actions, &self.row, self.note_to_self);
        let presentation = &self.presentation;
        self.title = title_of(
            &presentation.title,
            presentation.title_source,
            presentation.peer_id.as_deref(),
            self.note_to_self,
            names,
        );
        self.status = status_of(&self.row);
        self.badge = badge_of(&self.row);
        self.saying = saying_of(&self.row, &self.preview, names);
        self.expires_at_ms = self.row.last_message.as_ref().and_then(|last| {
            let kept = last.retention_seconds.is_some_and(|seconds| seconds > 0);
            let at = i64::try_from(last.retention_expires_at?).ok()?;
            kept.then_some(EpochMs(at.saturating_mul(1000)))
        });
    }
}

/// Every pinned chat of the account, in the order of the list.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatPinState {
    pub ordered_group_ids: Vec<String>,
}
redact!(ChatPinState);

impl From<app::ChatPinState> for ChatPinState {
    fn from(value: app::ChatPinState) -> Self {
        Self {
            ordered_group_ids: value.ordered_group_ids,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatNotificationSettings {
    pub account_ref: String,
    pub account_id_hex: String,
    pub group_id_hex: String,
    pub muted: bool,
    /// Absent while `muted`: until the user unmutes it.
    pub muted_until_ms: Option<EpochMs>,
    pub updated_at_ms: EpochMs,
}
redact!(ChatNotificationSettings);

impl From<app::ChatNotificationSettings> for ChatNotificationSettings {
    fn from(value: app::ChatNotificationSettings) -> Self {
        Self {
            account_ref: value.account_ref,
            account_id_hex: value.account_id_hex,
            group_id_hex: value.group_id_hex,
            muted: value.muted,
            // Storage has a number for "not muted" too. `muted` tells that from "until unmuted".
            muted_until_ms: value
                .muted
                .then_some(value.muted_until_ms)
                .flatten()
                .map(EpochMs),
            updated_at_ms: EpochMs(value.updated_at_ms),
        }
    }
}

/// A chat as MDK gives it, for tests: this crate's, and with the feature `test-support` the app's.
#[cfg(any(test, feature = "test-support"))]
#[doc(hidden)]
pub mod testing {
    use marmot_app as app;

    /// A row of the list as MDK gives it.
    pub fn row(group_id_hex: &str) -> app::ChatListRow {
        app::ChatListRow {
            group_id_hex: group_id_hex.to_owned(),
            pinned: false,
            pinned_position: None,
            archived: false,
            pending_confirmation: false,
            lifecycle_state: cgka_traits::GroupLifecycleState::Stable,
            disbanding: false,
            disband_request: None,
            title: "PRIVATE title".to_owned(),
            group_name: "PRIVATE name".to_owned(),
            avatar_url: None,
            avatar: None,
            last_message: None,
            unread_count: 0,
            has_unread: false,
            manually_marked_unread: false,
            unread_mention_count: 0,
            has_unread_mention: false,
            first_unread_message_id_hex: None,
            last_read_message_id_hex: None,
            last_read_timeline_at: None,
            conversation_created_at: 100,
            activity_sort_at: 200,
            updated_at: 300,
            self_membership: app::SelfMembership::Member,
            conversation_kind: app::ChatConversationKind::Group,
            muted: false,
            muted_until_ms: None,
            leave_requested_at_ms: None,
            leave_blocked: false,
        }
    }

    /// A chat as MDK gives it.
    pub fn presented_row(group_id_hex: &str) -> app::PresentedChatRow {
        app::PresentedChatRow {
            draft_version: None,
            preview: app::SelectedChatPreview::Empty,
            actions: app::ChatListRowActions::default(),
            avatar_asset: None,
            row: row(group_id_hex),
            presentation: app::ConversationPresentation {
                title: app::PresentationText::Literal("PRIVATE title".to_owned()),
                avatar: app::SelectedAvatar::Placeholder {
                    stable_seed: "seed".to_owned(),
                    source: app::PresentationSource::GroupFallback,
                },
                title_source: app::PresentationSource::Group,
                avatar_source: app::PresentationSource::GroupFallback,
                peer_id: None,
                resolution: app::PresentationResolution::Cached,
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::{
        testing::{presented_row, row},
        *,
    };

    fn wire(value: impl Serialize) -> Value {
        serde_json::to_value(value).expect("serialise")
    }

    fn preview(kind: u64, deleted: bool) -> app::ChatListMessagePreview {
        app::ChatListMessagePreview {
            group_system: None,
            message_id_hex: "PRIVATE id".to_owned(),
            sender: "PRIVATE sender".to_owned(),
            sender_display_name: None,
            plaintext: "PRIVATE text".to_owned(),
            tags: vec![vec![
                "sticker".to_owned(),
                format!("30031:{}:cats", "ab".repeat(32)),
                "wave".to_owned(),
                "11".repeat(32),
            ]],
            kind,
            timeline_at: 1,
            retention_seconds: Some(0),
            retention_expires_at: None,
            deleted,
            deletion_source: app::DeletionSource::Admin,
            attachment_kind: Some(app::ChatListAttachmentKind::Mixed),
            attachment_count: 2,
            delivery_state: app::ChatListMessageDeliveryState::Pending,
            media_json: None,
        }
    }

    #[test]
    fn a_row_is_named_as_marmotkits_and_in_camel_case() {
        let value = wire(PresentedChatRow::from(presented_row("11")));
        assert_eq!(value["row"]["groupIdHex"], "11");
        assert_eq!(value["row"]["lifecycleState"], "stable");
        assert_eq!(value["row"]["selfMembership"], "member");
        assert_eq!(value["row"]["conversationKind"], "group");
        assert_eq!(value["preview"], json!({ "type": "empty" }));
        assert_eq!(value["actions"]["canStartLeave"], false);
        assert_eq!(
            value["presentation"]["title"],
            json!({ "type": "literal", "text": "PRIVATE title" })
        );
        assert_eq!(
            value["presentation"]["avatar"],
            json!({ "type": "placeholder", "stableSeed": "seed", "source": "groupFallback" })
        );
        assert_eq!(value["presentation"]["titleSource"], "group");
        assert_eq!(value["avatarAsset"], Value::Null);
    }

    #[test]
    fn attachment_kinds_delivery_states_and_lifecycles_keep_their_meaning() {
        use app::ChatListAttachmentKind as Kind;
        for (native, expected) in [
            (Kind::Photo, "photo"),
            (Kind::Video, "video"),
            (Kind::Audio, "audio"),
            (Kind::File, "file"),
            (Kind::Mixed, "mixed"),
        ] {
            assert_eq!(wire(ChatListAttachmentKind::from(native)), expected);
        }
        use app::ChatListMessageDeliveryState as Delivery;
        for (native, expected) in [
            (Delivery::NotApplicable, "notApplicable"),
            (Delivery::Pending, "pending"),
            (Delivery::Delivered, "delivered"),
            (Delivery::Failed, "failed"),
        ] {
            assert_eq!(wire(ChatListMessageDeliveryState::from(native)), expected);
        }
        use cgka_traits::GroupLifecycleState as Lifecycle;
        for (native, expected) in [
            (Lifecycle::Stable, "stable"),
            (Lifecycle::Unrecoverable, "unrecoverable"),
            (Lifecycle::Disbanded, "disbanded"),
        ] {
            assert_eq!(wire(GroupLifecycleState::from(native)), expected);
        }
        for (native, expected) in [
            (app::PresentationSource::PeerFallback, "peerFallback"),
            (app::PresentationSource::UnknownFallback, "unknownFallback"),
        ] {
            assert_eq!(wire(PresentationSource::from(native)), expected);
        }
        assert_eq!(
            wire(PresentationResolution::from(
                app::PresentationResolution::LastKnown
            )),
            "lastKnown"
        );
        assert_eq!(
            wire(AvatarAvailability::from(app::AvatarAvailability::Stale)),
            "stale"
        );
        assert_eq!(
            wire(AvatarAcquisitionState::from(
                app::AvatarAcquisitionState::RetryScheduled
            )),
            "retryScheduled"
        );
    }

    #[test]
    fn a_deleted_preview_shows_no_sticker() {
        let shown = ChatListMessagePreview::from(preview(9, false));
        assert_eq!(shown.sticker.expect("sticker").shortcode, "wave");
        let deleted = ChatListMessagePreview::from(preview(9, true));
        assert!(deleted.sticker.is_none());
        assert_eq!(wire(&deleted)["deletionSource"], "admin");
        assert_eq!(wire(&deleted)["attachmentKind"], "mixed");
        assert_eq!(wire(&deleted)["retentionSeconds"], 0, "off is not unknown");
        assert_eq!(wire(&deleted)["retentionExpiresAt"], Value::Null);
    }

    #[test]
    fn a_members_claim_about_the_group_names_nobody() {
        let event = |provenance| app::AppGroupSystemEvent {
            provenance,
            actor_display_name: Some("Actor".into()),
            subject_display_name: Some("Subject".into()),
            system_type: "member_added".into(),
            text: "text".into(),
            actor_account_id_hex: Some("aa".into()),
            subject_account_id_hex: Some("bb".into()),
            name: None,
            old_name: None,
            old_retention_seconds: None,
            new_retention_seconds: Some(0),
        };
        let known = wire(GroupSystemEvent::from(event(
            app::GroupSystemEventProvenance::AuthenticatedGroupState,
        )));
        assert_eq!(known["provenance"], "authenticatedGroupState");
        assert_eq!(known["actorAccountIdHex"], "aa");
        let claimed = wire(GroupSystemEvent::from(event(
            app::GroupSystemEventProvenance::MemberAuthored,
        )));
        for field in [
            "actorDisplayName",
            "subjectDisplayName",
            "actorAccountIdHex",
            "subjectAccountIdHex",
        ] {
            assert_eq!(claimed[field], Value::Null, "{field}");
        }
        assert_eq!(claimed["newRetentionSeconds"], 0);
    }

    #[test]
    fn a_pending_leave_is_shown_beside_an_active_membership() {
        let pending = wire(ChatListRow::from(app::ChatListRow {
            leave_requested_at_ms: Some(1_700_000_000_123),
            ..row("11")
        }));
        assert_eq!(pending["leaveRequestPending"], true);
        assert_eq!(pending["leaveRequestedAtMs"], 1_700_000_000_123_u64);
        assert_eq!(pending["selfMembership"], "member");
        let none = wire(ChatListRow::from(row("11")));
        assert_eq!(none["leaveRequestPending"], false);
        assert_eq!(none["leaveRequestedAtMs"], Value::Null);
    }

    #[test]
    fn a_pending_disband_and_a_failed_one_are_told_apart() {
        let request = cgka_traits::DisbandRequest {
            group_id: cgka_traits::GroupId::new(vec![0x11]),
            requested_at_ms: 1_700_000_000_456,
            status: cgka_traits::DisbandRequestStatus::Pending,
            last_prepared_epoch: None,
        };
        let value = wire(ChatListRow::from(app::ChatListRow {
            disbanding: true,
            disband_request: Some(request),
            ..row("11")
        }));
        assert_eq!(value["disbanding"], true);
        assert_eq!(
            value["disbandRequest"],
            json!({ "type": "pending", "requestedAtMs": 1_700_000_000_456_u64 })
        );
        let failed = DisbandRequest::from(app::AppDisbandRequest::Failed {
            requested_at_ms: 1,
            reason: app::AppDisbandFailureReason::NoLongerAdmin,
        });
        assert_eq!(
            wire(failed),
            json!({ "type": "failed", "requestedAtMs": 1, "reason": "noLongerAdmin" })
        );
    }

    #[test]
    fn mutes_are_unmuted_finite_or_indefinite() {
        let settings = |muted, muted_until_ms| {
            wire(ChatNotificationSettings::from(
                app::ChatNotificationSettings {
                    account_ref: "alice".into(),
                    account_id_hex: "aa".into(),
                    group_id_hex: "11".into(),
                    muted,
                    muted_until_ms,
                    updated_at_ms: 2,
                },
            ))["mutedUntilMs"]
                .clone()
        };
        assert_eq!(settings(false, Some(0)), Value::Null);
        assert_eq!(settings(true, None), Value::Null);
        assert_eq!(
            settings(true, Some(1_700_000_000_123)),
            1_700_000_000_123_i64
        );
        let far = wire(ChatListRow::from(app::ChatListRow {
            unread_count: u64::MAX,
            muted: true,
            muted_until_ms: Some(7),
            ..row("11")
        }));
        assert_eq!(far["mutedUntilMs"], 7);
        assert_eq!(far["unreadCount"], u32::MAX, "a count saturates");
    }

    #[test]
    fn drafts_and_titles_keep_what_the_screens_translate() {
        for (native, expected) in [
            (app::SelectedChatPreview::Message, "message"),
            (app::SelectedChatPreview::Invitation, "invitation"),
            (app::SelectedChatPreview::Empty, "empty"),
        ] {
            assert_eq!(wire(SelectedChatPreview::from(native))["type"], expected);
        }
        let draft = app::SelectedChatPreview::Draft(app::ChatListDraftPreview {
            text: "draft".into(),
            text_truncated: true,
            attachment_count: 1,
            attachment_kind: Some(app::ChatListAttachmentKind::File),
        });
        assert_eq!(
            wire(SelectedChatPreview::from(draft)),
            json!({ "type": "draft", "draft": {
                "text": "draft", "textTruncated": true, "attachmentCount": 1, "attachmentKind": "file",
            } })
        );
        assert_eq!(
            wire(PresentationText::from(
                app::PresentationText::UnnamedGroup {
                    member_count: Some(3)
                }
            )),
            json!({ "type": "unnamedGroup", "memberCount": 3 })
        );
        assert_eq!(
            wire(PresentationText::from(
                app::PresentationText::UnavailableConversation
            )),
            json!({ "type": "unavailableConversation" })
        );
    }

    #[test]
    fn a_pictures_keys_stay_in_rust() {
        let image = app::ChatListAvatar {
            image_hash_hex: "cc".repeat(32),
            image_key_hex: "aa".repeat(32),
            image_nonce_hex: "dd".repeat(12),
            image_upload_key_hex: "bb".repeat(32),
            media_type: Some("image/png".to_owned()),
        };
        let mut presented = presented_row("11");
        presented.row.avatar = Some(image.clone());
        presented.presentation.avatar = app::SelectedAvatar::EncryptedGroupImage {
            image,
            cache_key: "key".into(),
        };
        let value = wire(PresentedChatRow::from(presented));
        assert_eq!(
            value["presentation"]["avatar"],
            json!({
                "type": "encryptedGroupImage",
                "image": { "imageHashHex": "cc".repeat(32), "mediaType": "image/png" },
                "cacheKey": "key",
            })
        );
        let text = value.to_string();
        for secret in ["aa".repeat(32), "bb".repeat(32), "dd".repeat(12)] {
            assert!(!text.contains(&secret));
        }
    }

    #[test]
    fn nothing_private_is_in_debug_output() {
        let mut presented = presented_row("PRIVATE group");
        presented.row.last_message = Some(preview(9, false));
        presented.preview = app::SelectedChatPreview::Draft(app::ChatListDraftPreview {
            text: "PRIVATE draft".into(),
            text_truncated: false,
            attachment_count: 0,
            attachment_kind: None,
        });
        let row = PresentedChatRow::from(presented);
        let pins = ChatPinState {
            ordered_group_ids: vec!["PRIVATE".into()],
        };
        let text = format!(
            "{row:?} {:?} {:?} {:?} {:?} {:?} {pins:?}",
            row.row, row.row.last_message, row.preview, row.presentation, row.presentation.title
        );
        assert!(!text.contains("PRIVATE"), "{text}");
    }
}
