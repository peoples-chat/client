// SPDX-License-Identifier: AGPL-3.0-only
//! Reading attachments: which ones are kept here, their bytes, downloads, automatic downloads, copies for other apps, and
//! the history of a chat's attachments. The commands are in commands/media_read.rs. See docs/attachments.md.

pub(crate) mod access;
pub(crate) mod auto_download;
pub(crate) mod handoff;
pub(crate) mod history;
pub(crate) mod policy;
pub(crate) mod serve;
pub(crate) mod transfers;

pub use access::{AttachmentLocalAsset, AttachmentLocalTarget};
pub use auto_download::{MediaAutoDownloadLevel, MediaAutoDownloadLevels, MediaAutoDownloadType};
pub use handoff::{
    AttachmentHandoff, AttachmentHandoffOpening, AttachmentHandoffProgress,
    AttachmentHandoffReleaseOutcome,
};
pub use history::{
    AttachmentCategory, AttachmentEntry, AttachmentHistoryChange, AttachmentHistoryVersion,
    AttachmentPageRead, AttachmentRole,
};
pub use policy::{AttachmentDownloadPolicy, AttachmentPermissionChanged};
pub use transfers::{
    AttachmentControl, AttachmentTransferSnapshot, AttachmentTransferState,
    AttachmentTransferStatus, AutomaticAttachmentRequest,
};

/// What an account's front end was given of its attachments. It goes with the account's scope.
#[derive(Default)]
pub(crate) struct ScopeAttachments {
    pub(crate) history: history::HistoryHandles,
    pub(crate) handoffs: handoff::Handoffs,
    /// Those that go out: see media/write.
    pub(crate) uploads: crate::media::write::Uploads,
}
