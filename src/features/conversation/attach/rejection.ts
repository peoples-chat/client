// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/AttachmentRejection.swift (displayName, reasonDescription)
// and whitenoise-ios/whitenoise-ios/Conversation/MediaComposerViews.swift (PhotoLibraryPickerError). The sentence for a video
// too large to send is peoples.chat's own (#1083).
import type { AttachmentRejection as Rejection } from "../../../backend/backend";
import { t, userFacingError } from "../../../i18n";
import { attachmentRefusalText } from "../../../i18n/attachmentRefusal";
import { formattedLimit } from "./limit";

/** What the refused file was, as the user would know it. */
export const rejectionName = ({ name }: Pick<Rejection, "name">) => name ?? t("attach.pasted-image");

/** Why it was refused, in White Noise's words. */
export function rejectionText({ reason }: Pick<Rejection, "reason">): string {
  switch (reason.type) {
    case "tooLarge":
      return t("attach.too-large-limit", { limit: formattedLimit(reason.limitBytes) });
    case "videoTooLarge":
      return t("attach.video-too-large", { limit: formattedLimit(reason.limitBytes) });
    case "unreadable":
      return t("attach.unreadable");
    case "limitReached":
      return t("attach.limit-reached", { count: reason.maxCount });
    case "exceedsBatchLimit":
      return t("attach.exceeds-batch-limit");
    case "refused":
      return attachmentRefusalText(reason.refusal);
    case "failed":
      return userFacingError(reason.error);
  }
}
