// SPDX-License-Identifier: AGPL-3.0-only
//! Reading attachments: which ones are kept here, their bytes, downloads, automatic downloads, copies for other apps, and
//! the history of a chat's attachments and its gallery. The commands are in api/media_read.rs. See docs/attachments.md.

pub mod access;
pub mod acquire;
pub mod auto_download;
pub mod document;
pub mod gallery;
pub mod handoff;
pub mod history;
pub mod policy;
pub mod serve;
pub mod transfers;

pub use access::{AttachmentLocalAsset, AttachmentLocalTarget};
pub use acquire::{AttachmentAcquisition, AttachmentDemand};
pub use auto_download::{MediaAutoDownloadLevel, MediaAutoDownloadLevels, MediaAutoDownloadType};
pub use document::{DocumentContent, DocumentFormat, SharedContact};
pub use gallery::MediaGalleryRead;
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
pub struct ScopeAttachments {
    pub history: history::HistoryHandles,
    pub handoffs: handoff::Handoffs,
    /// Those that go out: see media/write.
    pub uploads: crate::media::write::Uploads,
}
