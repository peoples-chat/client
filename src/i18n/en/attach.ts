// SPDX-License-Identifier: AGPL-3.0-only
// Attaching files. Wording from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageMediaAttachment.swift
// (MediaDraftProcessor.Failure) and MediaFileUpload.swift (MediaFileUploadFailure)
// The menu, the tray, paste and drop (#236): ComposerAttachmentOption.swift, ComposerBar.swift, MediaComposerViews.swift, and
// whitenoise-mac/whitenoise-mac/Views/ComposerViews.swift and Core/AttachmentRejection.swift
export const attach = {
  add: "Add attachment",
  // A photo or video from the Mac's Photos picker on its way in (#1078).
  "adding-image": "Adding photo…",
  "adding-video": "Adding video…",
  attachments: "Attachments",
  cancelled: "Cancelled",
  "chooser-failed": "Couldn’t open the file picker",
  dismiss: "Dismiss",
  "exceeds-batch-limit": "These attachments are too large to send together.",
  /** Sharing a person (#1007): the picker, and the card in a bubble. */
  "contact-title": "Share a contact",
  "contact-empty": "People you chat with appear here. Search for anyone by name or address.",
  "contact-kind": "Contact",
  "contact-open": "Contact: {name}",
  "contact-message": "Message {name}",
  "limit-reached":{ one: "You can send up to {count} attachment at once", other: "You can send up to {count} attachments at once" },
  /** The phone's drawer: what opens the rest of the options (m-attach, m-attach-more). */
  more: "More",
  "option-camera": "Camera",
  "option-contact": "Contact",
  "option-custom-emoji": "Custom Emoji",
  /** The option (m-attach). */
  "option-file": "File",
  /** The title of the computer's open panel (White Noise's). */
  "option-files": "Files",
  "option-gifs": "GIFs",
  "option-location": "Location",
  /** The option (m-attach) and the title of the computer's open panel. */
  "option-photos": "Photos and videos",
  "option-poll": "Poll",
  "option-stickers": "Stickers",
  "pasted-image": "Pasted image",
  /** The strip of the newest photos and videos in the phone's drawer (m-attach, #1062), and each of its squares. */
  recent: "Recent photos",
  "recent-photo": "Recent photo",
  "recent-video": "Recent video",
  "recent-video-length": "Recent video, {duration}",
  remove: "Remove {name}",
  /** A media message on its way (#1080): its attachments in the conversation while they are sent, and once it failed. */
  "outgoing-sending": "Sending",
  "outgoing-failed": "Not sent",
  /** The notice of a media message that failed, in the app and from the system: it names the chat. */
  "outgoing-failed-title": "Not sent to {chat}",
  "outgoing-failed-body": "A message with attachments could not be sent. Open the chat to try again or delete it.",
  /** The composer's camera button (m-chat). */
  "take-photo": "Take a photo",
  "too-large-limit": "That attachment is too large to send. The limit is {limit}.",
  /** A video over the sending limit, refused as it is picked (#1083). */
  "video-too-large": "This video is too large to send. A video can be up to {limit}.",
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
