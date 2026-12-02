// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/AttachmentHandoff.swift (AttachmentHandoffFailure),
// TranscriptMediaSheet.swift and MessageDocumentPreview.swift (Share), whitenoise-android/app/src/main/res/values/strings.xml
// (no_share_target_available, outbound_share_failed, media_file_unreadable)
// Sharing out, and the photo picker.
export const share = {
  share: "Share",
  /** Android's chooser. */
  "chooser-title": "Share",
  "not-ready": "This attachment is not ready yet.",
  "storage-full": "This device is out of storage. Free up some space and try again.",
  "try-again": "Please try again.",
  unreadable: "Attachment couldn’t be read",
  "no-target": "No share target available",
  failed: "Couldn’t open sharing",
  "picked-unreadable": "Couldn't read this file. Select it again.",
  "picker-failed": "Couldn’t open the photo library",
  /** Android's share_to: where what another app shared goes. */
  "share-to": "Share to",
} as const;
