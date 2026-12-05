// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/
// NotificationDeliveryController.kt (setBackgroundConnectionEnabled, onBackgroundConnectionStartRejected,
// onBackgroundConnectionRuntimeExhausted: what the user is told).
import { answeredError, type BackgroundErrorCode } from "../../backend/backend";
import { useBackendEvent } from "../../backend/hooks";
import { type MessageKey, t, userFacingError } from "../../i18n";
import { toasts } from "../../ui";

/** What White Noise shows: a title, and for a refused service also why. */
const MESSAGES: Record<BackgroundErrorCode, { title: MessageKey; message?: MessageKey }> = {
  backgroundUnavailable: { title: "background.unavailable" },
  noActiveAccount: { title: "background.no-active-account" },
  notificationPermissionNeeded: { title: "background.permission-needed" },
  notificationsNotEnabled: { title: "background.couldnt-enable-notifications" },
  foregroundServiceBlocked: { title: "background.couldnt-keep-connected", message: "background.foreground-service-blocked" },
};

/** `error` if it is one of the background connection's own. */
export function backgroundErrorCode(error: unknown): BackgroundErrorCode | null {
  const inner = answeredError(error);
  if (typeof inner !== "object" || inner === null || !("code" in inner)) return null;
  const { code } = inner;
  return typeof code === "string" && Object.hasOwn(MESSAGES, code) ? (code as BackgroundErrorCode) : null;
}

/** The toast for what turning the connection on or off answered. */
export function backgroundErrorToast(error: unknown): { title: string; message?: string } {
  const code = backgroundErrorCode(error);
  if (!code) return { title: userFacingError(error) };
  const { title, message } = MESSAGES[code];
  return message ? { title: t(title), message: t(message) } : { title: t(title) };
}

/**
 * Says when Android refused the service the user turned on, wherever the user is: the choice is off again. When the
 * runtime would not start in the service the choice is off as well, and nothing is said, as in White Noise.
 */
export function useBackgroundConnectionNotices(onChange?: () => void) {
  useBackendEvent("backgroundConnectionChanged", ({ stop }) => {
    if (stop === "startRejected") toasts.error(backgroundErrorToast({ code: "foregroundServiceBlocked" }));
    onChange?.();
  });
}
