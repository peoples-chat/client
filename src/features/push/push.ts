// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (NotificationSettingsActionError)
// and NotificationCoordinator.swift (syncNativePushRegistrationIfEnabled: what the user is told).
import { answeredError, type PushErrorCode, type PushPlatform } from "../../backend/backend";
import { useBackendEvent } from "../../backend/hooks";
import { type MessageKey, t, userFacingError } from "../../i18n";
import { toasts } from "../../ui";

const MESSAGES: Record<PushErrorCode, MessageKey> = {
  permissionDenied: "notifications.permission-denied",
  pushNotConfigured: "notifications.push-not-configured",
  pushUnavailable: "notifications.push-unavailable",
  missingPushToken: "notifications.token-missing",
  pushTokenTimedOut: "notifications.token-timed-out",
  pushTokenFailed: "notifications.token-failed",
};

/** `error` if it is push's own, such as `permissionDenied`, where a screen offers the system's settings. */
export function pushErrorCode(error: unknown): PushErrorCode | null {
  const inner = answeredError(error);
  if (typeof inner !== "object" || inner === null || !("code" in inner)) return null;
  const { code } = inner;
  return typeof code === "string" && Object.hasOwn(MESSAGES, code) ? (code as PushErrorCode) : null;
}

/** The text for what a command about notifications or push answered. `platform` is the push status's. */
export function pushErrorMessage(error: unknown, platform: PushPlatform): string {
  const code = pushErrorCode(error);
  return code ? t(MESSAGES[code], { service: platform === "fcm" ? "FCM" : "APNS" }) : userFacingError(error);
}

/** Says when an account could not be registered for push. The back end says it once until it works again. */
export function usePushNotices() {
  useBackendEvent("pushRegistrationFailed", () => {
    toasts.error({ title: t("notifications.registration-failed"), message: t("notifications.keep-trying") });
  });
}
