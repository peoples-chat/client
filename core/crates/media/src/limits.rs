// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Conversation/MediaFileUpload.swift (MediaUploadRoute,
// MediaFileUploadLimit, MediaFileUploadProgress) and MessageMediaAttachment.swift (MediaDraftProcessor's limits);
// MAX_VIDEO_SEND_BYTES is peoples.chat's own (#1083): White Noise has no limit of its own for a video.
//! How large attachments may be, alone and together, and how far an upload is.

use serde::Serialize;
use specta::Type;

use super::kinds::MediaAttachmentKind;

/// What encryption adds to each attachment.
pub const AEAD_TAG_BYTES: u64 = 16;
/// Attachments in one message.
pub const MAX_ATTACHMENT_COUNT: usize = 10;
/// A picture as it is sent.
pub const MAX_IMAGE_ATTACHMENT_BYTES: u64 = 10 * 1024 * 1024;
/// A picture is decoded whole before it is made smaller, so its source is bounded below the attachment limit.
pub const MAX_IMAGE_SOURCE_BYTES: u64 = 50 * 1024 * 1024;
/// MDK's largest encrypted blob (512 MiB) less the tag.
pub const MAX_ATTACHMENT_BYTES: u64 = 512 * 1024 * 1024 - AEAD_TAG_BYTES;
/// A video as it is sent, after any shrinking: the public media servers take one upload of the whole encrypted file, and
/// a larger one times out or is refused (#1083). Where video is not shrunk, the file as picked.
pub const MAX_VIDEO_SEND_BYTES: u64 = 100 * 1024 * 1024;
/// Whether a video is made smaller before it is sent (#1084): with AVFoundation, on a Mac and an iPhone.
pub const VIDEO_SHRINKS: bool = cfg!(any(target_os = "macos", target_os = "ios"));
/// A video as it is picked: where it is shrunk, any MDK can take, as the result is bounded; elsewhere what may be sent.
pub const MAX_VIDEO_SOURCE_BYTES: u64 = if VIDEO_SHRINKS {
    MAX_ATTACHMENT_BYTES
} else {
    MAX_VIDEO_SEND_BYTES
};
/// Bytes that come over the boundary rather than from a file: what White Noise keeps in a draft inline.
pub const MAX_DRAFT_ATTACHMENT_BYTES: u64 = 50 * 1024 * 1024;
/// From this size together a batch goes from files, as do videos and documents always.
pub const FILE_BACKED_THRESHOLD_BYTES: u64 = 4 * 1024 * 1024;
/// MDK's bound on one send: the ciphertext of all its attachments. This crate names no MDK crate, so the number is
/// written here; the app's test `the_largest_send_is_mdks` holds it to `marmot_app::MAX_FILE_MEDIA_CIPHERTEXT_BYTES`.
pub const MAX_FILE_MEDIA_CIPHERTEXT_BYTES: u64 = 900 * 1024 * 1024;

/// The limits, for the screens: what they refuse before reading a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MediaUploadLimits {
    pub max_attachment_count: u32,
    #[specta(type = u32)]
    pub max_image_source_bytes: u64,
    #[specta(type = u32)]
    pub max_image_attachment_bytes: u64,
    #[specta(type = u32)]
    pub max_attachment_bytes: u64,
    #[specta(type = u32)]
    pub max_video_send_bytes: u64,
    /// A video as picked: larger than what is sent where it is shrunk first (#1084).
    #[specta(type = u32)]
    pub max_video_source_bytes: u64,
    #[specta(type = u32)]
    pub max_inline_bytes: u64,
    #[specta(type = u32)]
    pub max_batch_ciphertext_bytes: u64,
    pub aead_tag_bytes: u32,
}

pub const LIMITS: MediaUploadLimits = MediaUploadLimits {
    max_attachment_count: MAX_ATTACHMENT_COUNT as u32,
    max_image_source_bytes: MAX_IMAGE_SOURCE_BYTES,
    max_image_attachment_bytes: MAX_IMAGE_ATTACHMENT_BYTES,
    max_attachment_bytes: MAX_ATTACHMENT_BYTES,
    max_video_send_bytes: MAX_VIDEO_SEND_BYTES,
    max_video_source_bytes: MAX_VIDEO_SOURCE_BYTES,
    max_inline_bytes: MAX_DRAFT_ATTACHMENT_BYTES,
    max_batch_ciphertext_bytes: MAX_FILE_MEDIA_CIPHERTEXT_BYTES,
    aead_tag_bytes: AEAD_TAG_BYTES as u32,
};

/// The size a file may have as it is prepared: a picture its decoding limit, a video the sending limit (after any
/// shrinking, which bounds the source by `MAX_VIDEO_SOURCE_BYTES`), anything else the attachment limit.
pub fn max_source_bytes(kind: MediaAttachmentKind) -> u64 {
    match kind {
        MediaAttachmentKind::Image => MAX_IMAGE_SOURCE_BYTES,
        MediaAttachmentKind::Video => MAX_VIDEO_SEND_BYTES,
        _ => MAX_ATTACHMENT_BYTES,
    }
}

/// Which of MDK's uploads carries a batch.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaUploadRoute {
    /// The bytes cross in memory.
    Bytes,
    /// MDK streams each from a file, with progress and cancelling.
    Files,
}

impl MediaUploadRoute {
    /// Videos and documents always go from files, the rest once the batch is large. The whole batch takes one route.
    pub fn route(kinds: &[MediaAttachmentKind], byte_counts: &[u64]) -> Self {
        if kinds.iter().any(|kind| {
            matches!(
                kind,
                MediaAttachmentKind::Video | MediaAttachmentKind::Document
            )
        }) {
            return Self::Files;
        }
        let mut total: u64 = 0;
        for count in byte_counts {
            match total.checked_add(*count) {
                Some(sum) => total = sum,
                None => return Self::Files,
            }
        }
        if total >= FILE_BACKED_THRESHOLD_BYTES {
            Self::Files
        } else {
            Self::Bytes
        }
    }
}

/// The ciphertext MDK counts against its bound: each attachment's bytes and its tag. None when the sum overflows.
pub fn ciphertext_bytes(plaintext_byte_counts: &[u64]) -> Option<u64> {
    plaintext_byte_counts.iter().try_fold(0u64, |total, count| {
        total.checked_add(*count)?.checked_add(AEAD_TAG_BYTES)
    })
}

/// Whether a file of `byte_count` still fits in one send beside attachments of `counts`, so a refused file is never read.
pub fn fits(byte_count: u64, alongside: &[u64], limit: u64) -> bool {
    let mut counts = alongside.to_vec();
    counts.push(byte_count);
    ciphertext_bytes(&counts).is_some_and(|total| total <= limit)
}

/// The attachments, in order, that still fit beside `existing`, and how many were refused.
pub fn admitting(added: &[u64], existing: &[u64], limit: u64) -> (Vec<usize>, usize) {
    let mut counts = existing.to_vec();
    let mut admitted = Vec::new();
    for (index, count) in added.iter().enumerate() {
        if fits(*count, &counts, limit) {
            counts.push(*count);
            admitted.push(index);
        }
    }
    let refused = added.len() - admitted.len();
    (admitted, refused)
}

/// How far an upload of one attachment is, 0 to 1. MDK counts each attachment through copying, encrypting and sending,
/// each over the whole file (sending with the tag). A batch shows only the furthest file, so it has no fraction.
pub fn upload_fraction(processed_bytes: u64, plaintext_byte_counts: &[u64]) -> Option<f64> {
    let [count] = plaintext_byte_counts else {
        return None;
    };
    if *count == 0 {
        return None;
    }
    let total = 3.0 * (*count as f64 + AEAD_TAG_BYTES as f64);
    Some((processed_bytes as f64 / total).clamp(0.0, 1.0))
}

/// How far a copy into the draft is, 0 to 1.
pub fn copy_fraction(processed_bytes: u64, byte_count: u64) -> Option<f64> {
    (byte_count > 0).then(|| (processed_bytes as f64 / byte_count as f64).clamp(0.0, 1.0))
}

/// The part of the loading tile's ring a video's encode takes (#1085); the copy of the smaller file takes the rest.
pub const ENCODE_SHARE: f64 = 0.9;

/// How far a video that is encoded and then copied is, 0 to 1: its encode first, then its copy.
pub fn encode_then_copy_fraction(encoded: f64, copied: Option<f64>) -> f64 {
    let copied = copied.unwrap_or(0.0).clamp(0.0, 1.0);
    ENCODE_SHARE * encoded.clamp(0.0, 1.0) + (1.0 - ENCODE_SHARE) * copied
}

#[cfg(test)]
mod tests {
    use super::*;
    use MediaAttachmentKind as Kind;

    #[test]
    fn the_limits_are_white_noise_s() {
        assert_eq!(MAX_ATTACHMENT_BYTES, 536_870_896);
        assert_eq!(MAX_FILE_MEDIA_CIPHERTEXT_BYTES, 900 * 1024 * 1024);
        assert_eq!(max_source_bytes(Kind::Image), 50 * 1024 * 1024);
        assert_eq!(max_source_bytes(Kind::Document), MAX_ATTACHMENT_BYTES);
        assert_eq!(LIMITS.max_attachment_count, 10);
    }

    #[test]
    fn a_video_may_be_100_mb_as_sent() {
        assert_eq!(MAX_VIDEO_SEND_BYTES, 100 * 1024 * 1024);
        assert_eq!(LIMITS.max_video_send_bytes, MAX_VIDEO_SEND_BYTES);
        assert_eq!(max_source_bytes(Kind::Video), MAX_VIDEO_SEND_BYTES);
        assert!(max_source_bytes(Kind::Audio) > MAX_VIDEO_SEND_BYTES);
    }

    #[test]
    fn a_video_that_is_shrunk_may_be_picked_larger() {
        assert_eq!(LIMITS.max_video_source_bytes, MAX_VIDEO_SOURCE_BYTES);
        let apple = cfg!(any(target_os = "macos", target_os = "ios"));
        assert_eq!(VIDEO_SHRINKS, apple);
        let expected = if apple {
            MAX_ATTACHMENT_BYTES
        } else {
            MAX_VIDEO_SEND_BYTES
        };
        assert_eq!(MAX_VIDEO_SOURCE_BYTES, expected);
        // What is sent stays bounded either way.
        assert_eq!(max_source_bytes(Kind::Video), MAX_VIDEO_SEND_BYTES);
    }

    #[test]
    fn videos_documents_and_large_batches_go_from_files() {
        assert_eq!(
            MediaUploadRoute::route(&[Kind::Video], &[10]),
            MediaUploadRoute::Files
        );
        assert_eq!(
            MediaUploadRoute::route(&[Kind::Image, Kind::Document], &[1, 1]),
            MediaUploadRoute::Files
        );
        assert_eq!(
            MediaUploadRoute::route(&[Kind::Image], &[FILE_BACKED_THRESHOLD_BYTES - 1]),
            MediaUploadRoute::Bytes
        );
        assert_eq!(
            MediaUploadRoute::route(
                &[Kind::Image, Kind::Audio],
                &[FILE_BACKED_THRESHOLD_BYTES / 2; 2]
            ),
            MediaUploadRoute::Files
        );
        assert_eq!(
            MediaUploadRoute::route(&[Kind::Image], &[u64::MAX, 1]),
            MediaUploadRoute::Files
        );
    }

    #[test]
    fn each_attachment_counts_with_its_tag() {
        assert_eq!(ciphertext_bytes(&[]), Some(0));
        assert_eq!(ciphertext_bytes(&[10, 20]), Some(62));
        assert_eq!(ciphertext_bytes(&[u64::MAX]), None);
        assert!(fits(100 - 32 - 16, &[16], 100));
        assert!(!fits(100 - 32 - 15, &[16], 100));
        assert!(!fits(u64::MAX, &[], u64::MAX));
    }

    #[test]
    fn what_no_longer_fits_is_refused_in_order() {
        let (admitted, refused) = admitting(&[50, 40, 10], &[10], 100);
        // 10+16 = 26; 50+16 → 92; 40 would pass; 10+16 → 118 too.
        assert_eq!(admitted, vec![0]);
        assert_eq!(refused, 2);
        let (admitted, refused) = admitting(&[10, 10], &[], 100);
        assert_eq!((admitted, refused), (vec![0, 1], 0));
    }

    #[test]
    fn progress_shows_for_one_attachment_only() {
        assert_eq!(upload_fraction(0, &[100]), Some(0.0));
        assert_eq!(upload_fraction(348, &[100]), Some(1.0));
        assert_eq!(upload_fraction(10_000, &[100]), Some(1.0));
        assert!((upload_fraction(116, &[100]).expect("one") - 1.0 / 3.0).abs() < 1e-9);
        assert_eq!(upload_fraction(5, &[100, 100]), None);
        assert_eq!(upload_fraction(5, &[0]), None);
        assert_eq!(copy_fraction(50, 100), Some(0.5));
        assert_eq!(copy_fraction(5, 0), None);
    }

    #[test]
    fn an_encode_fills_most_of_the_ring_and_the_copy_the_rest() {
        assert_eq!(encode_then_copy_fraction(0.0, None), 0.0);
        assert!((encode_then_copy_fraction(0.5, None) - 0.45).abs() < 1e-9);
        assert!((encode_then_copy_fraction(1.0, None) - 0.9).abs() < 1e-9);
        assert!((encode_then_copy_fraction(1.0, Some(0.5)) - 0.95).abs() < 1e-9);
        assert!((encode_then_copy_fraction(1.0, Some(1.0)) - 1.0).abs() < 1e-9);
        assert!((encode_then_copy_fraction(7.0, Some(-1.0)) - 0.9).abs() < 1e-9);
    }
}
