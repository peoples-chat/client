// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Conversation/MessageMediaAttachment.swift (MediaDraftProcessor.Failure)
// and MediaFileUpload.swift (MediaFileUploadFailure)
// From why an attachment was not added to its sentence, as `userFacingError` is for errors.
import type { AttachmentRefusal } from "../backend/backend";
import { t } from "./index";

/** White Noise's sentence for a refusal. */
export function attachmentRefusalText(refusal: AttachmentRefusal): string {
  switch (refusal.reason) {
    case "unsupportedImage":
      return t("attach.refused-unsupported-image");
    case "unsupportedAttachment":
      return t("attach.refused-unsupported-attachment");
    case "encodingFailed":
      return t("attach.refused-encoding-failed");
    case "attachmentTooLarge":
      return t("attach.refused-attachment-too-large");
    case "exceedsTransferLimit":
      return t("attach.refused-exceeds-transfer-limit", { count: refusal.attachmentCount });
    case "sourceUnavailable":
      return t("attach.refused-source-unavailable");
  }
}
