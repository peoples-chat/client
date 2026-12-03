// SPDX-License-Identifier: AGPL-3.0-only
// Attaching files. Wording from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageMediaAttachment.swift
// (MediaDraftProcessor.Failure) and MediaFileUpload.swift (MediaFileUploadFailure)
// The menu, the tray, paste and drop (#236): ComposerAttachmentOption.swift, ComposerBar.swift, MediaComposerViews.swift, and
// whitenoise-mac/whitenoise-mac/Views/ComposerViews.swift and Core/AttachmentRejection.swift
export const attach = {
  add: "Add attachment",
  attachments: "Attachments",
  cancelled: "Cancelled",
  "chooser-failed": "Couldn’t open the file picker",
  dismiss: "Dismiss",
  "exceeds-batch-limit": "These attachments are too large to send together.",
  "limit-reached": { one: "You can send up to {count} attachment at once", other: "You can send up to {count} attachments at once" },
  "option-camera": "Camera",
  "option-contact": "Contact",
  "option-custom-emoji": "Custom Emoji",
  "option-files": "Files",
  "option-gifs": "GIFs",
  "option-location": "Location",
  "option-photos": "Photos and Videos",
  "option-poll": "Poll",
  "option-stickers": "Stickers",
  "pasted-image": "Pasted image",
  remove: "Remove {name}",
  "retry-upload": "Retry upload",
  /** The composer's camera button (m-chat). */
  "take-photo": "Take a photo",
  "too-large-limit": "That attachment is too large to send. The limit is {limit}.",
  unavailable: "Media is not available in this group",
  unreadable: "That attachment could not be opened.",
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
