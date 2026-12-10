// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/NativePushDelivery.kt
// (NotificationDeliveryMode, notificationDeliveryMode) and NotificationDeliveryControllerModeSelection.kt (applyMode,
// selectFcmTransport, selectPersistentTransport).
//! Android's two ways to deliver notifications in a build with push: push (FCM wakes the app) or local (the background
//! connection keeps the relays open). The choice is the device's, for every signed-in account. Switching confirms the
//! new way before the old one stops, so that there is never a moment with neither.
import type { BackgroundConnection, Commands, NotificationSettings, PushStatus } from "../../backend/backend";

export type DeliveryMode = "fcm" | "local";

/** Push is offered only where it can be used: a build with a server, and a phone with what push needs. */
export const pushUsable = (status: PushStatus | null) => status !== null && status.unavailable === null;

/** Whether the phone refused to notify: nothing shows, whatever the account chose (the chat list's card, #409). */
export async function notifyPermissionDenied(commands: Pick<Commands, "pushStatus">): Promise<boolean> {
  const status = await commands.pushStatus();
  return status.status === "ok" && status.data.permission === "denied";
}

/** One truthful choice from the account's setting and the background connection (`notificationDeliveryMode`). */
export function deliveryMode(
  settings: NotificationSettings | null,
  connection: BackgroundConnection | null,
  status: PushStatus | null,
): DeliveryMode {
  return pushUsable(status) && settings?.nativePushEnabled === true && connection?.enabled !== true ? "fcm" : "local";
}

/** Why a selection stopped; `null` when it went through. White Noise tells the user only the first two. */
export type DeliveryFailure =
  | { kind: "permissionNeeded" }
  | { kind: "couldNotEnableNotifications"; error: unknown }
  | { kind: "failed"; error: unknown };

type DeliveryCommands = Pick<
  Commands,
  | "notificationPermission"
  | "notificationSettings"
  | "setLocalNotificationsEnabled"
  | "setNativePushEnabled"
  | "backgroundConnection"
  | "setBackgroundConnectionEnabled"
>;

class Stop extends Error {
  constructor(readonly failure: DeliveryFailure) {
    super(failure.kind);
  }
}

async function answer<Data>(call: Promise<{ status: "ok"; data: Data } | { status: "error"; error: unknown }>) {
  const answered = await call;
  if (answered.status === "error") throw new Stop({ kind: "failed", error: answered.error });
  return answered.data;
}

/**
 * Applies the user's choice (`applyMode` with rendering on). `accountRefs` are the signed-in accounts; the active one
 * goes first. Answers the active account's settings as they are afterwards, and what stopped it, if anything did.
 */
export async function selectDelivery(
  commands: DeliveryCommands,
  mode: DeliveryMode,
  activeAccountRef: string,
  accountRefs: readonly string[],
): Promise<DeliveryFailure | null> {
  try {
    if ((await commands.notificationPermission()) !== "granted") return { kind: "permissionNeeded" };
    // An explicit choice turns the account's notifications on first: either way only shows what is notified.
    const active = await answer(commands.notificationSettings(activeAccountRef));
    if (!active.localNotificationsEnabled) {
      const enabled = await commands.setLocalNotificationsEnabled(activeAccountRef, true);
      if (enabled.status === "error") return { kind: "couldNotEnableNotifications", error: enabled.error };
      if (!enabled.data.localNotificationsEnabled) return { kind: "couldNotEnableNotifications", error: null };
    }
    const ordered = [activeAccountRef, ...accountRefs.filter((account) => account !== activeAccountRef)];
    if (mode === "fcm") await selectPush(commands, activeAccountRef, ordered);
    else await selectLocal(commands, activeAccountRef, ordered);
    return null;
  } catch (error) {
    if (error instanceof Stop) return error.failure;
    return { kind: "failed", error };
  }
}

/**
 * `selectFcmTransport`: every account gets push as its notifications are, and only once all are registered does the
 * background connection stop. A failure gives every account back what it had, and the connection stays.
 */
async function selectPush(commands: DeliveryCommands, activeAccountRef: string, accounts: readonly string[]) {
  const previous = new Map<string, boolean>();
  const connected = await answer(commands.backgroundConnection());
  let stopAttempted = false;
  try {
    for (const account of accounts) {
      const settings = await answer(commands.notificationSettings(account));
      previous.set(account, settings.nativePushEnabled);
      const desired = settings.localNotificationsEnabled;
      if (settings.nativePushEnabled === desired) continue;
      const updated = await answer(commands.setNativePushEnabled(account, desired));
      if (updated.nativePushEnabled !== desired) throw new Stop({ kind: "failed", error: null });
    }
    stopAttempted = true;
    await answer(commands.setBackgroundConnectionEnabled(activeAccountRef, false));
  } catch (error) {
    // `settleFailedFcmDelivery`: every account and the background connection go back to what they were.
    for (const [account, native] of previous) {
      await commands.setNativePushEnabled(account, native).catch(() => undefined);
    }
    if (stopAttempted && connected.enabled) await commands.setBackgroundConnectionEnabled(activeAccountRef, true).catch(() => undefined);
    throw error;
  }
}

/**
 * `selectPersistentTransport`: the background connection is established first; only then does every account leave push.
 * If an account cannot, the connection stays on, so that nothing is left without delivery, and it can be tried again.
 */
async function selectLocal(commands: DeliveryCommands, activeAccountRef: string, accounts: readonly string[]) {
  const connection = await answer(commands.setBackgroundConnectionEnabled(activeAccountRef, true));
  if (!connection.enabled) throw new Stop({ kind: "failed", error: null });
  for (const account of accounts) {
    const updated = await answer(commands.setNativePushEnabled(account, false));
    if (updated.nativePushEnabled) throw new Stop({ kind: "failed", error: null });
  }
}
