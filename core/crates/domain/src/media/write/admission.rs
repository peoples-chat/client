// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MediaComposerViews.swift (PhotoLibrarySelection:
// admitsSelection, budgetCost, remainingBudget), MediaApprovalView.remainingSelectionLimit, and
// whitenoise-mac/whitenoise-mac/Core/AttachmentRejection.swift (the reasons)
//! What is refused before a file is read: too many, too large, nothing in it, too much together.

use serde::{Deserialize, Serialize};
use specta::Type;

use super::{
    chosen::MOVIE_EXTENSIONS,
    kinds::{MediaAttachmentKind, safe_file_extension},
    limits::MediaUploadLimits,
    prepare::AttachmentRefusal,
};
use crate::{ipc::redact, subscriptions::OpenError};

/// A file the user picked, pasted or dropped, before it is read.
#[derive(Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentCandidate {
    /// None for a pasted picture, which has no name of its own.
    pub name: Option<String>,
    /// What the system says it is; empty when it says nothing.
    pub media_type: String,
    #[specta(type = u32)]
    pub size: u64,
}
redact!(AttachmentCandidate);

/// Why a file was not taken.
#[derive(Clone, Debug, PartialEq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RejectionReason {
    TooLarge {
        #[specta(type = u32)]
        limit_bytes: u64,
    },
    /// A video over what may be picked (#1083, #1084): the media servers would not take it, or it is too large to shrink.
    VideoTooLarge {
        #[specta(type = u32)]
        limit_bytes: u64,
    },
    Unreadable,
    LimitReached {
        max_count: u32,
    },
    ExceedsBatchLimit,
    /// Read, and not added to the draft: why, as White Noise says it (`src/i18n/attachmentRefusal.ts`).
    Refused {
        refusal: AttachmentRefusal,
    },
    /// Adding it failed.
    Failed {
        error: OpenError,
    },
}

impl AttachmentCandidate {
    pub fn kind(&self) -> MediaAttachmentKind {
        // A pasted picture has no name, and its type says it is one.
        MediaAttachmentKind::of_source(Some(&self.media_type), self.name.as_deref())
    }

    /// Whether it is taken as a video: by its type, or by its name when it has none.
    pub fn is_video(&self) -> bool {
        if self.kind() == MediaAttachmentKind::Video {
            return true;
        }
        self.media_type.trim().is_empty()
            && safe_file_extension(self.name.as_deref()).is_some_and(|extension| {
                MOVIE_EXTENSIONS.contains(&extension.to_ascii_lowercase().as_str())
            })
    }

    /// What it may take of the message's bound: a picture is encoded again, so at most what it can become; anything else is
    /// sent as it is.
    pub fn cost(&self, limits: &MediaUploadLimits) -> u64 {
        if self.kind() == MediaAttachmentKind::Image {
            limits.max_image_attachment_bytes
        } else {
            self.size
        }
    }

    /// The most it may be (`MediaDraftProcessor.maxSourceBytes`). A video may be what can be sent (#1083) where nothing
    /// shrinks it; a Mac and an iPhone shrink it first (#1084), so there it may be larger as picked, and what is still too
    /// large once it is shrunk is refused then. `inline`: it comes as bytes from the web view, which carries at most
    /// `max_inline_bytes`.
    pub fn source_cap(&self, limits: &MediaUploadLimits, inline: bool) -> u64 {
        let cap = if self.kind() == MediaAttachmentKind::Image {
            limits.max_image_source_bytes
        } else if self.is_video() {
            limits
                .max_attachment_bytes
                .min(limits.max_video_source_bytes)
        } else {
            limits.max_attachment_bytes
        };
        if inline {
            cap.min(limits.max_inline_bytes)
        } else {
            cap
        }
    }
}

/// The ciphertext of attachments of these sizes, each with its tag: MDK's bound is on that.
pub fn ciphertext_bytes(sizes: &[u64], limits: &MediaUploadLimits) -> u64 {
    sizes.iter().fold(0, |sum, size| {
        sum.saturating_add(*size)
            .saturating_add(u64::from(limits.aead_tag_bytes))
    })
}

/// Takes what fits, in order, beside what the draft has (`existing`, their sizes) and what is being added (`adding`, their
/// costs). Each is its cost, or why it was refused. `inline` as for `source_cap`.
pub fn admit(
    candidates: &[AttachmentCandidate],
    limits: &MediaUploadLimits,
    existing: &[u64],
    adding: &[u64],
    inline: bool,
) -> Vec<Result<u64, RejectionReason>> {
    let taken = existing.len() + adding.len();
    let mut remaining_count = (limits.max_attachment_count as usize).saturating_sub(taken);
    let together: Vec<u64> = existing.iter().chain(adding).copied().collect();
    let mut remaining_budget = limits
        .max_batch_ciphertext_bytes
        .saturating_sub(ciphertext_bytes(&together, limits));
    candidates
        .iter()
        .map(|candidate| {
            if remaining_count == 0 {
                return Err(RejectionReason::LimitReached {
                    max_count: limits.max_attachment_count,
                });
            }
            if candidate.size == 0 {
                return Err(RejectionReason::Unreadable);
            }
            let cap = candidate.source_cap(limits, inline);
            if candidate.size > cap {
                // A video is said to be one, with the most it can be from where it came (#1083).
                return Err(if candidate.is_video() {
                    RejectionReason::VideoTooLarge { limit_bytes: cap }
                } else {
                    RejectionReason::TooLarge { limit_bytes: cap }
                });
            }
            let cost = candidate.cost(limits);
            let budget = cost.saturating_add(u64::from(limits.aead_tag_bytes));
            if budget > remaining_budget {
                return Err(RejectionReason::ExceedsBatchLimit);
            }
            remaining_count -= 1;
            remaining_budget -= budget;
            Ok(cost)
        })
        .collect()
}

#[cfg(test)]
#[path = "admission_tests.rs"]
mod tests;
