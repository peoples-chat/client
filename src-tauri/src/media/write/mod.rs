// SPDX-License-Identifier: AGPL-3.0-only
//! Sending attachments: what they become before they go (pictures made smaller and without metadata, their ThumbHash, the
//! waveform of sound, the size of a video), adding them to a draft from a file or from bytes, uploading the draft's attachments with progress
//! and cancelling, and sending the draft with them. The commands are in commands/media_write.rs. See docs/uploads.md.

pub mod chosen;
pub(crate) mod flow;
pub mod kinds;
pub mod limits;
pub mod outbox;
pub mod prepare;
pub mod quality;
pub(crate) mod shrink;
#[cfg(any(target_os = "macos", target_os = "ios"))]
pub(crate) mod shrink_apple;
pub mod thumbhash;
pub(crate) mod uploads;
pub mod video_dim;
pub mod waveform;

pub use flow::{
    DraftAttachmentRequest, DraftAttachmentStaging, DraftAttachmentUpload, UploadedAttachment,
};
pub use limits::MediaUploadLimits;
pub use prepare::{AttachmentRefusal, AttachmentSource};
pub use quality::MediaQuality;
pub use uploads::TransferProgress;
pub(crate) use uploads::Uploads;
