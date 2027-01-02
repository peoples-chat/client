// SPDX-License-Identifier: AGPL-3.0-only
//! The chat list: what its rows and queries are on the wire, and which rows of a window changed. The commands are in
//! api/chats.rs. See docs/chats.md.

pub mod first_days;
pub mod muted;
pub mod notes;
mod offer;
mod query;
pub mod real_chat;
mod row;
pub mod saying;
pub mod search;
mod window;
pub mod with_left;

pub use offer::{ChatAction, MuteDuration, RowOffer};
pub use query::{ChatListCondition, ChatListFilterNode, ChatListView, ChatListViewQuery};
pub use row::{
    AvatarAcquisitionState, AvatarAsset, AvatarAvailability, ChatConversationKind,
    ChatListAttachmentKind, ChatListAvatar, ChatListDraftPreview, ChatListMessageDeliveryState,
    ChatListMessagePreview, ChatListRow, ChatListRowActions, ChatNotificationSettings,
    ChatPinState, ConversationPresentation, DeletionSource, DisbandFailureReason, DisbandRequest,
    EpochMs, GroupLifecycleState, GroupSystemEvent, GroupSystemEventProvenance,
    PresentationResolution, PresentationSource, PresentationText, PresentedChatRow, SelectedAvatar,
    SelectedChatPreview, StickerRef,
};
pub use window::{
    ChatListAnchorOutcome, ChatListDiff, ChatListPageDirection, ChatListWindowUpdate,
};

#[cfg(any(test, feature = "test-support"))]
#[doc(hidden)]
pub use row::testing::presented_row;
