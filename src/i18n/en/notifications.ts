// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (NotificationSettingsActionError)
// and NotificationCoordinator.swift.
// Notifications. {service} is APNS or FCM: the name of a push service is not translated.
export const notifications = {
  "permission-denied": "Notifications are disabled in system settings.",
  "push-not-configured": "Native push server configuration is missing.",
  "push-unavailable": "Native push isn’t available on this device.",
  "token-missing": "{service} has not returned a device token yet.",
  "token-timed-out":
    "{service} did not return a new device token in time. Try again, or check notification permission in Settings.",
  "token-failed": "{service} registration failed.",
  "registration-failed": "Push registration failed",
  "keep-trying": "We'll keep trying in the background.",
  // The phone's local notifications (plugins/notify).
  unavailable: "Notifications unavailable",
  failed: "Notification failed",
  // A notification's actions (whitenoise-ios/whitenoise-ios/Core/AppState+NotificationActions.swift). "Message too
  // long" is the composer's.
  "reply-not-sent": "Reply not sent",
  "mark-read-failed": "Couldn't mark as read",
  "open-chat-to-try-again": "Open the chat to try again.",
  // One chat's notifications (whitenoise-ios/whitenoise-ios/Group/ChatNotificationsView.swift, GroupDetailsViewModel.swift
  // notifyModeSummary, Chats/ChatMuteAction.swift MutedChatMentionsCopy).
  "chat-title": "Notifications",
  "chat-notify-about": "Notify me about",
  "chat-mode-all": "All messages",
  "chat-mode-mentionsOnly": "Only mentions",
  "chat-mode-nothing": "Nothing",
  "chat-summary-all": "On",
  "chat-summary-mentionsOnly": "Mentions",
  "chat-summary-nothing": "Muted",
  "chat-summary-unavailable": "Unavailable",
  "chat-footer":
    "Applies on this device only. Messages still arrive and count as unread. With “Only mentions”, this chat notifies only when someone mentions you.",
  "chat-footer-mentions":
    "Applies on this device only. Messages still arrive and count as unread. With “Only mentions”, this chat notifies only when someone mentions you. With “Nothing”, mentions still notify unless “Mentions in muted chats” is turned off in Notifications settings.",
  "chat-could-not-load": "Couldn't load notification settings",
  "chat-could-not-update": "Couldn't update notifications",
  "chat-retry": "Retry",
} as const;
