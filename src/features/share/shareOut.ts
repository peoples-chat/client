// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/AttachmentHandoff.swift (AttachmentShareFile,
// AttachmentHandoffOpening.failure, AttachmentHandoffFailure), MessageDocumentPreview.swift (DocumentSharePresentation:
// the copy is released when the sheet is gone, and a failure reads "Attachment couldn’t be read") and
// whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/share/OutboundShare.kt (presentOutboundShareFailure);
// saveToPhone from whitenoise-android's ui/conversation/media/MediaViewer.kt (Save into the gallery, "Saved to gallery")
// An attachment or a text to the system's share sheet, or a picture or film to the photo library.
import type { AttachmentLocalTarget, Backend, ShareOutcome } from "../../backend/backend";
import { hasCode, unwrap } from "../../backend/call";
import { type MessageKey, t } from "../../i18n";
import { toasts } from "../../ui";

/** Why nothing was shared, as the user is told. */
export type ShareFailure = "notReady" | "storageFull" | "tryAgain" | "unreadable" | "noTarget" | "failed" | "saveFailed";

export type ShareResult = { type: "shared"; completed: boolean } | { type: "cancelled" } | { type: "failed"; failure: ShareFailure };

export const shareFailureText: Record<ShareFailure, MessageKey> = {
  notReady: "share.not-ready",
  storageFull: "share.storage-full",
  tryAgain: "share.try-again",
  unreadable: "share.unreadable",
  noTarget: "share.no-target",
  failed: "share.failed",
  // The photo library did not take it.
  saveFailed: "media.save-failed",
};

/** What the share sheet answered, as a result. */
function outcome(answer: ShareOutcome): ShareResult {
  switch (answer.type) {
    case "shared":
      return { type: "shared", completed: answer.completed };
    case "noTarget":
      return { type: "failed", failure: "noTarget" };
    // The copy was released before the sheet opened: "Attachment couldn’t be read".
    case "notLent":
      return { type: "failed", failure: "unreadable" };
    case "unsupported":
    case "failed":
      return { type: "failed", failure: "failed" };
  }
}

/** Why the copy could not be made (`AttachmentHandoffOpening.failure`). */
export function handoffFailure(error: unknown): ShareFailure {
  if (hasCode(error, "StorageFull")) return "storageFull";
  // A copy that could not be protected was released: White Noise asks to try again.
  if (hasCode(error, "Io")) return "tryAgain";
  return "unreadable";
}

export interface SharedAttachment {
  scopeId: string;
  groupIdHex: string;
  target: AttachmentLocalTarget;
}

/**
 * Lends a plaintext copy of an attachment that is kept here to the share sheet, and releases it when the sheet is gone, also
 * when that failed. The attachment must be here: one that is not is "not ready yet".
 */
export async function shareAttachment(backend: Backend, { scopeId, groupIdHex, target }: SharedAttachment): Promise<ShareResult> {
  const { commands } = backend;
  let opening;
  try {
    opening = await unwrap(commands.openAttachmentHandoff(scopeId, groupIdHex, target, crypto.randomUUID()));
  } catch (error) {
    return { type: "failed", failure: handoffFailure(error) };
  }
  if (opening.type === "cancelled") return { type: "cancelled" };
  if (opening.type === "notHeld") return { type: "failed", failure: "notReady" };
  const { handoff } = opening;
  try {
    // By its lease: the back end finds the copy, its name and its type, and shares nothing it did not lend.
    const answer = await commands.shareOut({ text: null, leases: [handoff.lease], title: t("share.chooser-title") });
    return outcome(answer);
  } catch {
    return { type: "failed", failure: "failed" };
  } finally {
    // It need not be waited for: it is tried again, and the scope's end releases what is left.
    void unwrap(commands.releaseAttachmentHandoff(handoff.lease)).catch(() => {});
  }
}

export type SaveToPhoneResult = { type: "saved" } | ShareResult;

/**
 * "Save to phone": puts a picture or film that is kept here into the phone's photo library, as White Noise Android's viewer
 * saves to the gallery (MediaViewer.kt). When the user refused the library, or it takes no such file, the same copy goes to
 * the share sheet instead, where the system's own Save Image is. The copy is released when either is done.
 */
export async function saveToPhone(backend: Backend, { scopeId, groupIdHex, target }: SharedAttachment): Promise<SaveToPhoneResult> {
  const { commands } = backend;
  let opening;
  try {
    opening = await unwrap(commands.openAttachmentHandoff(scopeId, groupIdHex, target, crypto.randomUUID()));
  } catch (error) {
    return { type: "failed", failure: handoffFailure(error) };
  }
  if (opening.type === "cancelled") return { type: "cancelled" };
  if (opening.type === "notHeld") return { type: "failed", failure: "notReady" };
  const { lease } = opening.handoff;
  try {
    const saved = await commands.saveToPhotos(lease);
    switch (saved.type) {
      case "saved":
        return { type: "saved" };
      case "notLent":
        return { type: "failed", failure: "unreadable" };
      case "failed":
        return { type: "failed", failure: "saveFailed" };
      case "denied":
      case "unsupported":
        return outcome(await commands.shareOut({ text: null, leases: [lease], title: t("share.chooser-title") }));
    }
  } catch {
    return { type: "failed", failure: "failed" };
  } finally {
    void unwrap(commands.releaseAttachmentHandoff(lease)).catch(() => {});
  }
}

/** A text, such as a link, to the share sheet. */
export async function shareText(backend: Backend, text: string): Promise<ShareResult> {
  try {
    return outcome(await backend.commands.shareOut({ text, leases: [], title: t("share.chooser-title") }));
  } catch {
    return { type: "failed", failure: "failed" };
  }
}

/** Tells the user why it was not shared; says nothing otherwise. True when it went to the sheet. */
export function reportShare(result: ShareResult): boolean {
  if (result.type === "failed") toasts.error({ title: t(shareFailureText[result.failure]) });
  return result.type === "shared";
}
