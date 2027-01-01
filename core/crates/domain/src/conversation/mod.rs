// SPDX-License-Identifier: AGPL-3.0-only
//! Conversation windows: what their messages are on the wire, and what changed in a window. The commands are in
//! commands/conversation.rs. See docs/conversation.md.

pub mod actions;
mod cache;
pub mod composer;
pub mod content;
pub mod custom_emoji;
pub mod emoji;
pub(crate) mod follow;
pub mod forward;
pub mod hidden;
pub mod link_previews;
mod markdown;
mod media;
pub mod messages;
pub mod mutations;
pub mod navigation;
pub mod outgoing;
pub mod polls;
pub mod read_marker;
pub mod search;
pub mod stickers;
mod timeline;
mod window;
pub mod withheld;

pub use actions::{Deletion, MessageActions};
pub use content::{AgentOperation, AgentStatus, Delivery, MessageContent};
pub use markdown::{
    BodyBlock, BodyListItem, BodyMarker, BodyPart, BodyRun, LinkAction, LinkHost, LinkTarget,
    MarkdownAlignment, MarkdownAutolinkKind, MarkdownBlock, MarkdownCodeBlockKind,
    MarkdownDocument, MarkdownInline, MarkdownLinkDestinationKind, MarkdownListItem,
    MarkdownListKind, MarkdownNostrEntity, MarkdownNostrHrp, MarkdownTableCell,
    MarkdownTimestampStyle, MessageBody, PreviewReference, parse_markdown_document,
};
pub use media::{
    EncryptedMediaVersion, MediaAttachmentOutcome, MediaAttachmentReference,
    MediaAttachmentRejection, MediaLocator, Nature,
};
pub use timeline::timeline_record;
pub use timeline::{
    BackupHistorySource, HistoryImportProvenance, HistoryImportSource, PollOptionResult,
    PollProjection, PollType, TimelineEditSummary, TimelineMessageRecord, TimelineReplyPreview,
    TimelineThreadRef,
};
pub(crate) use window::lifecycle;
pub use window::target_message;
pub use window::{
    Composer, ComposerClosed, ConversationAnchorKind, ConversationAnchorOutcome,
    ConversationCapabilities, ConversationCommands, ConversationDiff, ConversationHeader,
    ConversationIdentity, ConversationMessage, ConversationMessageReferences,
    ConversationOpenReadState, ConversationOpenTarget, ConversationPageDirection,
    ConversationParticipation, ConversationReaction, ConversationReactions,
    ConversationSystemReferences, ConversationWindowRevision, ConversationWindowUpdate, OnItsWay,
    SelectedMessageDraft, SelectedMessageDraftAttachment, SelectedMessageDraftContent,
};
