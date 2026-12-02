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
} as const;
