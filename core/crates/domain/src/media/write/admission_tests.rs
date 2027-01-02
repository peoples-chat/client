// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/MediaFileUploadTests.swift (the picker's size gate and
// budget)

use super::*;

const MIB: u64 = 1024 * 1024;

/// As a computer that shrinks no video (#1084).
const LIMITS: MediaUploadLimits = MediaUploadLimits {
    max_attachment_count: 10,
    max_image_source_bytes: 50 * MIB,
    max_image_attachment_bytes: 10 * MIB,
    max_attachment_bytes: 512 * MIB - 16,
    max_video_send_bytes: 100 * MIB,
    max_video_source_bytes: 100 * MIB,
    max_inline_bytes: 50 * MIB,
    max_batch_ciphertext_bytes: 900 * MIB,
    aead_tag_bytes: 16,
};

fn file(name: &str, media_type: &str, size: u64) -> AttachmentCandidate {
    AttachmentCandidate {
        name: Some(name.to_owned()),
        media_type: media_type.to_owned(),
        size,
    }
}

/// The places taken, and the refusals with their places.
fn split(answers: &[Result<u64, RejectionReason>]) -> (Vec<usize>, Vec<(usize, RejectionReason)>) {
    let mut taken = Vec::new();
    let mut refused = Vec::new();
    for (index, answer) in answers.iter().enumerate() {
        match answer {
            Ok(_) => taken.push(index),
            Err(reason) => refused.push((index, reason.clone())),
        }
    }
    (taken, refused)
}

#[test]
fn at_most_ten_in_a_message_with_what_the_draft_has() {
    let files: Vec<_> = (0..4)
        .map(|index| file(&format!("{index}.pdf"), "application/pdf", 100))
        .collect();
    let (taken, refused) = split(&admit(&files, &LIMITS, &[100; 7], &[], false));
    assert_eq!(taken, [0, 1, 2]);
    assert_eq!(
        refused,
        [(3, RejectionReason::LimitReached { max_count: 10 })]
    );
}

#[test]
fn an_empty_file_cannot_be_opened() {
    let answers = admit(
        &[file("a.pdf", "application/pdf", 0)],
        &LIMITS,
        &[],
        &[],
        false,
    );
    assert_eq!(answers, [Err(RejectionReason::Unreadable)]);
}

#[test]
fn a_picture_above_50_mib_and_anything_else_above_512_mib_is_too_large() {
    let files = [
        file("a.jpg", "image/jpeg", 50 * MIB + 1),
        file("a.pdf", "application/pdf", 512 * MIB),
        file("b.pdf", "application/pdf", 200 * MIB),
    ];
    let (taken, refused) = split(&admit(&files, &LIMITS, &[], &[], false));
    assert_eq!(taken, [2]);
    assert_eq!(
        refused,
        [
            (
                0,
                RejectionReason::TooLarge {
                    limit_bytes: 50 * MIB
                }
            ),
            (
                1,
                RejectionReason::TooLarge {
                    limit_bytes: 512 * MIB - 16
                }
            ),
        ]
    );
}

#[test]
fn a_video_above_100_mib_cannot_be_sent_whatever_it_comes_from() {
    let files = [
        file("a.mp4", "video/mp4", 100 * MIB),
        file("b.mov", "video/quicktime", 100 * MIB + 1),
        // Known by its name alone, as a file from the share sheet may be.
        file("c.mov", "", 120 * MIB),
    ];
    let (taken, refused) = split(&admit(&files, &LIMITS, &[], &[], false));
    assert_eq!(taken, [0]);
    let too_large = RejectionReason::VideoTooLarge {
        limit_bytes: 100 * MIB,
    };
    assert_eq!(refused, [(1, too_large.clone()), (2, too_large)]);
    // A sound of that size still goes.
    let sound = admit(
        &[file("a.m4a", "audio/mp4", 120 * MIB)],
        &LIMITS,
        &[],
        &[],
        false,
    );
    assert!(sound[0].is_ok());
}

#[test]
fn where_a_video_is_shrunk_first_it_may_be_picked_larger_up_to_what_mdk_takes() {
    let shrinking = MediaUploadLimits {
        max_video_source_bytes: 512 * MIB - 16,
        ..LIMITS
    };
    let picked = file("IMG_0001.MOV", "video/quicktime", 120 * MIB);
    assert!(admit(std::slice::from_ref(&picked), &shrinking, &[], &[], false)[0].is_ok());
    assert_eq!(picked.source_cap(&shrinking, false), 512 * MIB - 16);
    let huge = file("b.mov", "video/quicktime", 512 * MIB);
    assert_eq!(
        admit(&[huge], &shrinking, &[], &[], false),
        [Err(RejectionReason::VideoTooLarge {
            limit_bytes: 512 * MIB - 16
        })]
    );
    assert!(matches!(
        admit(&[picked], &LIMITS, &[], &[], false)[0],
        Err(RejectionReason::VideoTooLarge { .. })
    ));
}

#[test]
fn bytes_from_the_web_view_are_at_most_50_mib() {
    let video = file("a.mp4", "video/mp4", 1);
    assert_eq!(video.source_cap(&LIMITS, true), 50 * MIB);
    assert_eq!(video.source_cap(&LIMITS, false), 100 * MIB);
    assert_eq!(
        file("a.pdf", "application/pdf", 1).source_cap(&LIMITS, false),
        512 * MIB - 16
    );
    // A video dropped or picked in the web view is refused over its limit, still as a video.
    assert_eq!(
        admit(
            &[file("a.mp4", "video/mp4", 60 * MIB)],
            &LIMITS,
            &[],
            &[],
            true
        ),
        [Err(RejectionReason::VideoTooLarge {
            limit_bytes: 50 * MIB
        })]
    );
    assert_eq!(
        admit(
            &[file("a.pdf", "application/pdf", 60 * MIB)],
            &LIMITS,
            &[],
            &[],
            true
        ),
        [Err(RejectionReason::TooLarge {
            limit_bytes: 50 * MIB
        })]
    );
}

#[test]
fn together_they_stay_below_mdks_bound_and_a_picture_counts_as_what_it_can_become() {
    let big = file("a.pdf", "application/pdf", 500 * MIB);
    let files = [big.clone(), big, file("c.jpg", "image/jpeg", 40 * MIB)];
    let answers = admit(&files, &LIMITS, &[], &[], false);
    assert_eq!(
        answers,
        [
            Ok(500 * MIB),
            Err(RejectionReason::ExceedsBatchLimit),
            Ok(10 * MIB)
        ]
    );
}

#[test]
fn a_pasted_picture_without_a_name_is_a_picture() {
    let pasted = AttachmentCandidate {
        name: None,
        media_type: "image/png".to_owned(),
        size: 1,
    };
    assert_eq!(pasted.kind(), MediaAttachmentKind::Image);
    assert_eq!(pasted.cost(&LIMITS), 10 * MIB);
}
