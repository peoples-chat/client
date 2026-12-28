// SPDX-License-Identifier: AGPL-3.0-only
//! Sending attachments: what they become before they go (pictures made smaller and without metadata, their ThumbHash, the
//! waveform of sound, the size of a video), adding them to a draft from a file or from bytes, uploading the draft's attachments with progress
//! and cancelling, and sending the draft with them. The commands are in commands/media_write.rs. See docs/uploads.md.

pub mod chosen;
pub(crate) mod flow;
pub mod outbox;
pub(crate) mod shrink;
#[cfg(any(target_os = "macos", target_os = "ios"))]
pub(crate) mod shrink_apple;
pub(crate) mod uploads;

pub use flow::{
    DraftAttachmentRequest, DraftAttachmentStaging, DraftAttachmentUpload, UploadedAttachment,
};
pub use uploads::TransferProgress;
pub(crate) use uploads::Uploads;

// What is done to an attachment's bytes is the crate pc-media (docs/core-split/README.md, phase 1): `kinds`, `limits`,
// `prepare`, `quality`, `thumbhash`, `video_dim` and `waveform`. Its names are this module's too.
pub use pc_media::*;

#[cfg(test)]
mod tests {
    /// pc-media names no MDK crate, so it writes MDK's bound on one send as a number. An upgrade of MDK that changes
    /// the bound fails here.
    #[test]
    fn the_largest_send_is_mdks() {
        assert_eq!(
            super::limits::MAX_FILE_MEDIA_CIPHERTEXT_BYTES,
            marmot_app::MAX_FILE_MEDIA_CIPHERTEXT_BYTES
        );
    }
}
