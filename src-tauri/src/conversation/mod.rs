// SPDX-License-Identifier: AGPL-3.0-only
//! Conversation windows: what their messages are on the wire, and what changed in a window. The commands are in
//! commands/conversation.rs. See docs/conversation.md.

/// An enum that is the same in MDK, converted from it.
macro_rules! from_native {
    ($(#[$meta:meta])* $name:ident from $native:path { $($(#[$variant_meta:meta])* $variant:ident),+ $(,)? }) => {
        $(#[$meta])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, specta::Type)]
        #[serde(rename_all = "camelCase")]
        pub enum $name { $($(#[$variant_meta])* $variant),+ }

        impl From<$native> for $name {
            fn from(value: $native) -> Self {
                type Native = $native;
                match value { $(Native::$variant => Self::$variant),+ }
            }
        }
    };
}

mod cache;
mod markdown;
mod media;
mod timeline;
mod window;

pub use markdown::{
    MarkdownAlignment, MarkdownAutolinkKind, MarkdownBlock, MarkdownCodeBlockKind,
    MarkdownDocument, MarkdownInline, MarkdownLinkDestinationKind, MarkdownListItem,
    MarkdownListKind, MarkdownNostrEntity, MarkdownNostrHrp, MarkdownTableCell,
    MarkdownTimestampStyle, parse_markdown_document,
};
pub use media::{
    EncryptedMediaVersion, MediaAttachmentOutcome, MediaAttachmentReference,
    MediaAttachmentRejection, MediaLocator,
};
pub(crate) use timeline::timeline_record;
pub use timeline::{
    BackupHistorySource, HistoryImportProvenance, HistoryImportSource, PollOptionResult,
    PollProjection, PollType, TimelineEditSummary, TimelineMessageRecord, TimelineReplyPreview,
    TimelineThreadRef,
};
pub use window::{
    ConversationAnchorKind, ConversationAnchorOutcome, ConversationCapabilities,
    ConversationCommands, ConversationDiff, ConversationHeader, ConversationIdentity,
    ConversationMessage, ConversationMessageReferences, ConversationOpenReadState,
    ConversationOpenTarget, ConversationPageDirection, ConversationParticipation,
    ConversationReaction, ConversationReactions, ConversationSystemReferences,
    ConversationWindowRevision, ConversationWindowUpdate, SelectedMessageDraft,
    SelectedMessageDraftAttachment, SelectedMessageDraftContent,
};
pub(crate) use window::{lifecycle, target_message};
