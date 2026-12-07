// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MediaComposerViews.swift (PhotoLibrarySelection:
// admitsSelection, budgetCost, remainingBudget), MediaApprovalView.remainingSelectionLimit, and
// whitenoise-mac/whitenoise-mac/Core/AttachmentRejection.swift (the reasons and their sentences)
// What is refused before a file is read: too many, too large, nothing in it, too much together.
import type { MediaUploadLimits } from "../../../backend/backend";
import { kindOf, safeExtension } from "../../media/rules";

/** A film's names, for a file without a type: what the back end takes as one (`MOVIE_EXTENSIONS`). */
const videoExtensions = new Set(["mov", "mp4", "m4v"]);

/** Whether the back end will take this as a video: by its type, or by its name when it has none. */
export function isVideo({ name, type }: Candidate): boolean {
  if (kindOf(type, name ?? "") === "video") return true;
  const extension = type.trim() === "" && name !== null ? safeExtension(name) : null;
  return extension !== null && videoExtensions.has(extension.toLowerCase());
}

/** A file the user picked, pasted or dropped, before it is read. */
export interface Candidate {
  /** Null for a pasted picture, which has no name of its own. */
  name: string | null;
  type: string;
  size: number;
}

export type RejectionReason =
  | { type: "tooLarge"; limitBytes: number }
  /** A video over `maxVideoSourceBytes` (#1083, #1084): the media servers would not take it, or it is too large to shrink. */
  | { type: "videoTooLarge"; limitBytes: number }
  | { type: "unreadable" }
  | { type: "limitReached"; maxCount: number }
  | { type: "exceedsBatchLimit" }
  /** A refusal of the back end, already a sentence. */
  | { type: "other"; text: string };

export interface Admission {
  /** In the order they came. */
  admitted: number[];
  rejected: { index: number; reason: RejectionReason }[];
}

/** What a picture can become at most: it is encoded again. Anything else is sent as it is. */
export function budgetCost(candidate: Candidate, limits: MediaUploadLimits): number {
  return kindOf(candidate.type, candidate.name ?? "") === "image" ? limits.maxImageAttachmentBytes : candidate.size;
}

/** The ciphertext of these, each with its tag; MDK's bound is on that. */
export const ciphertextBytes = (sizes: readonly number[], limits: MediaUploadLimits) =>
  sizes.reduce((sum, size) => sum + size + limits.aeadTagBytes, 0);

/**
 * Takes what fits, in order, beside what the draft has (`existing`, their sizes) and what is being added (`adding`, their
 * costs). `inlineOnly`: the files come as bytes from the web view, which carries at most `maxInlineBytes`.
 */
export function admit(
  candidates: readonly Candidate[],
  { limits, existing, adding, inlineOnly }: { limits: MediaUploadLimits; existing: readonly number[]; adding: readonly number[]; inlineOnly: boolean },
): Admission {
  const admission: Admission = { admitted: [], rejected: [] };
  let remainingCount = limits.maxAttachmentCount - existing.length - adding.length;
  let remainingBudget = limits.maxBatchCiphertextBytes - ciphertextBytes([...existing, ...adding], limits);
  candidates.forEach((candidate, index) => {
    const reject = (reason: RejectionReason) => admission.rejected.push({ index, reason });
    if (remainingCount <= 0) return reject({ type: "limitReached", maxCount: limits.maxAttachmentCount });
    if (candidate.size <= 0) return reject({ type: "unreadable" });
    const cap = sourceCap(candidate, limits, inlineOnly);
    if (candidate.size > cap) {
      // A video is said to be one, with the most it can be from where it came (#1083).
      return reject({ type: isVideo(candidate) ? "videoTooLarge" : "tooLarge", limitBytes: cap });
    }
    const cost = budgetCost(candidate, limits) + limits.aeadTagBytes;
    if (cost > remainingBudget) return reject({ type: "exceedsBatchLimit" });
    remainingCount -= 1;
    remainingBudget -= cost;
    admission.admitted.push(index);
  });
  return admission;
}

/**
 * The most a file of this kind may be (`MediaDraftProcessor.maxSourceBytes`). A video may be what can be sent (#1083) where
 * nothing shrinks it; a Mac and an iPhone shrink it first (#1084), so there it may be larger as picked, and the back end
 * refuses what is still too large once it is shrunk.
 */
export function sourceCap(candidate: Candidate, limits: MediaUploadLimits, inlineOnly: boolean): number {
  const cap =
    kindOf(candidate.type, candidate.name ?? "") === "image"
      ? limits.maxImageSourceBytes
      : isVideo(candidate)
        ? Math.min(limits.maxAttachmentBytes, limits.maxVideoSourceBytes)
        : limits.maxAttachmentBytes;
  return inlineOnly ? Math.min(cap, limits.maxInlineBytes) : cap;
}

/** As the Mac formats a limit: in binary units, so 50 MiB reads "50 MB". */
export function formattedLimit(bytes: number, locale?: string): string {
  const units = ["bytes", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: value < 10 && unit > 0 ? 1 : 0 }).format(value);
  return `${number} ${units[unit]}`;
}
