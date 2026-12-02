// SPDX-License-Identifier: AGPL-3.0-only
// Attaching files. Wording from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageMediaAttachment.swift
// (MediaDraftProcessor.Failure) and MediaFileUpload.swift (MediaFileUploadFailure)
export const attach = {
  cancelled: "Cancelled",
  "refused-attachment-too-large": "That attachment is too large to send.",
  "refused-encoding-failed": "That attachment could not be prepared.",
  "refused-exceeds-transfer-limit": {
    one: "That attachment is too large to send.",
    other: "These attachments are too large to send together.",
  },
  "refused-source-unavailable": "That attachment could not be prepared.",
  "refused-unsupported-attachment": "That file type is not supported.",
  "refused-unsupported-image": "That image could not be opened.",
} as const;
