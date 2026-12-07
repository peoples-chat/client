// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/AttachmentRejection.swift (displayName, reasonDescription)
// and whitenoise-ios/whitenoise-ios/Conversation/MediaComposerViews.swift (PhotoLibraryPickerError). The sentence for a video
// too large to send is peoples.chat's own (#1083).
import { t } from "../../../i18n";
import { formattedLimit } from "./admission";
import type { Rejection } from "./model";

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
    case "other":
      return reason.text;
  }
}
