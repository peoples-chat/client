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
  // Settings in a build with push (#1089). iPhone: whitenoise-ios/whitenoise-ios/Settings/NotificationSettingsView.swift.
  // APNS is the name of Apple's push service and is not translated.
  "native-push": "Native Push",
  "native-push-hint": "Helps notifications arrive when peoples.chat is closed.",
  "native-push-incomplete": "Native Push setup is incomplete.",
  "try-again": "Try Again",
  developer: "Developer",
  "apns-token": "APNS token",
  "token-received": "Received",
  "token-not-received": "Not received",
  "push-server": "Push server",
  "push-server-configured": "Configured",
  "push-server-not-configured": "Not configured",
  "token-fingerprint": "Token fingerprint",
  "request-apns-token": "Request APNS Token",
  "refresh-apns-token": "Refresh APNS Token",
  "sync-native-registration": "Sync Native Registration",
  // Android: whitenoise-android/app/src/main/res/values/strings.xml (delivery, notification_delivery_*,
  // local_notifications, native_push_*_subtitle).
  delivery: "Delivery",
  "delivery-push": "Push notifications",
  "delivery-push-detail":
    "Uses Google servers (Firebase Cloud Messaging) to briefly wake peoples.chat, which then checks securely for messages.",
  "delivery-local": "Local notifications",
  "delivery-local-detail": "Keeps a persistent connection while notifications are on.",
  "push-needs-play-services": "Requires compatible Google Play services.",
  "push-needs-firebase": "Unavailable: Firebase isn’t configured or failed to start.",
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
  // "Invite sent" (#409, board 7.1.6), and the chat list's card while notifications are off.
  "invite-sent": "Invite sent",
  "invite-sent-text": "Whoever opens your link lands in a chat with you.",
  "invite-sent-reason": "To hear when they join, allow notifications. Your phone asks you next.",
  "go-to-chats": "Go to my chats",
  "off-card-title": "Notifications are off",
  "off-card-text": "You won’t hear about new messages.",
  "off-card-action": "Turn on",
  "off-card-dismiss": "Not now",
} as const;
