// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MediaComposerViews.swift (PhotoLibrarySelection:
// admitsSelection, budgetCost, remainingBudget), MediaApprovalView.remainingSelectionLimit, and
// whitenoise-mac/whitenoise-mac/Core/AttachmentRejection.swift (the reasons)
// The fake's copy of core/crates/domain/src/media/write/admission.rs: what is refused before a file is read.
import type { AttachmentCandidate, MediaUploadLimits, RejectionReason } from "../backend";
import { kindOf, safeExtension } from "../../features/media/rules";

/** A film's names, for a file without a type, as `MOVIE_EXTENSIONS`. */
const videoExtensions = new Set(["mov", "mp4", "m4v"]);

const nameOf = ({ name }: AttachmentCandidate) => name ?? "";

/** Whether it is taken as a video: by its type, or by its name when it has none. */
function isVideo(candidate: AttachmentCandidate): boolean {
  if (kindOf(candidate.mediaType, nameOf(candidate)) === "video") return true;
  const extension = candidate.mediaType.trim() === "" && candidate.name ? safeExtension(candidate.name) : null;
  return extension !== null && videoExtensions.has(extension.toLowerCase());
}

/** What a picture can become at most: it is encoded again. Anything else is sent as it is. */
const cost = (candidate: AttachmentCandidate, limits: MediaUploadLimits) =>
  kindOf(candidate.mediaType, nameOf(candidate)) === "image" ? limits.maxImageAttachmentBytes : candidate.size;

/** The most a file of this kind may be, as `source_cap`. */
function sourceCap(candidate: AttachmentCandidate, limits: MediaUploadLimits, inline: boolean): number {
  const cap =
    kindOf(candidate.mediaType, nameOf(candidate)) === "image"
      ? limits.maxImageSourceBytes
      : isVideo(candidate)
        ? Math.min(limits.maxAttachmentBytes, limits.maxVideoSourceBytes)
        : limits.maxAttachmentBytes;
  return inline ? Math.min(cap, limits.maxInlineBytes) : cap;
}

const ciphertextBytes = (sizes: readonly number[], limits: MediaUploadLimits) =>
  sizes.reduce((sum, size) => sum + size + limits.aeadTagBytes, 0);

/** As `admit`: for each, in order, what it may take of the message's bound, or why it is refused. */
export function admit(
  candidates: readonly AttachmentCandidate[],
  limits: MediaUploadLimits,
  existing: readonly number[],
  adding: readonly number[],
  inline: boolean,
): ({ cost: number } | { reason: RejectionReason })[] {
  let remainingCount = limits.maxAttachmentCount - existing.length - adding.length;
  let remainingBudget = limits.maxBatchCiphertextBytes - ciphertextBytes([...existing, ...adding], limits);
  return candidates.map((candidate) => {
    if (remainingCount <= 0) return { reason: { type: "limitReached", maxCount: limits.maxAttachmentCount } };
    if (candidate.size <= 0) return { reason: { type: "unreadable" } };
    const cap = sourceCap(candidate, limits, inline);
    if (candidate.size > cap) return { reason: { type: isVideo(candidate) ? "videoTooLarge" : "tooLarge", limitBytes: cap } };
    const taken = cost(candidate, limits);
    if (taken + limits.aeadTagBytes > remainingBudget) return { reason: { type: "exceedsBatchLimit" } };
    remainingCount -= 1;
    remainingBudget -= taken + limits.aeadTagBytes;
    return { cost: taken };
  });
}
