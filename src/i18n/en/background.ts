// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/res/values/strings.xml (keep_connected_in_background,
// toast_background_connection_*, toast_couldnt_keep_connected, toast_android_blocked_foreground_service,
// toast_no_active_account, toast_notification_permission_needed, toast_couldnt_enable_notifications).
// The background connection on Android.
export const background = {
  "keep-connected": "Keep connected in the background",
  "keep-connected-detail": "Keep checking for new messages while peoples.chat is in the background.",
  enabled: "Background connection enabled",
  disabled: "Background connection disabled",
  "couldnt-keep-connected": "Couldn't keep connected",
  "foreground-service-blocked": "Android blocked the foreground service start.",
  "no-active-account": "No active profile",
  "permission-needed": "Notification permission needed",
  "couldnt-enable-notifications": "Couldn't enable notifications",
  unavailable: "Only Android keeps a connection in the background.",
} as const;
