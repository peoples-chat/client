// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/Localizable.xcstrings (the keys LocalNotificationProjection.swift,
// NotificationPresentationPolicy.swift and ForegroundNotificationBatch.swift use). The same sentences are in
// core/crates/domain/src/notify/text.rs for the wake collector, which has no translation.
export const notificationText = {
  "new-encrypted-message": "New encrypted message",
  "group-invite": "Group invite",
  "invitation-to": "Request to join {group}",
  "open-to-view-invite": "Open peoples.chat to view the invite",
  "removed-from-chat": "You were removed from this chat.",
  "now-admin": "You are now an admin.",
  "no-longer-admin": "You are no longer an admin.",
  "group-message": "Group message",
  "mentioned-you-with": "{sender} mentioned you: {preview}",
  "mentioned-you": "{sender} mentioned you",
  "sender-said": "{sender}: {preview}",
  "sent-a-message": "{sender} sent a message",
  "reacted-to": "Reacted {emoji} to: “{target}”",
  reacted: "Reacted {emoji}",
  "sender-reacted-to": "{sender} reacted {emoji} to: “{target}”",
  "sender-reacted": "{sender} reacted {emoji}",
  "more-messages": { one: "{count} more message", other: "{count} more messages" },
  "new-messages": { one: "{count} new message", other: "{count} new messages" },
  // Not White Noise's, which has no radio: the title of a message that came over the radio (#1047).
  "by-radio": "{text} · by radio",
  // Not White Noise's, which has no calls: a missed call (design audit P3).
  "missed-call-from": "Missed call from {name}",
  "missed-call": "Missed call",
  "voice-call": "Voice call",
  "video-call": "Video call",
  someone: "Someone",
  sticker: "Sticker",
  gif: "GIF via GIPHY",
  // Not White Noise's, which shows the link or the key: a shared location or person (design audit P3).
  location: "Location",
  contact: "Contact",
  "contact-named": "Contact: {name}",
  "preferences-unwritable": "Your notification settings couldn’t be saved. Try again.",
  "preferences-unavailable": "Notification settings aren’t available on this device.",
} as const;
