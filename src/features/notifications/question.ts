// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/NotificationCoordinator.swift (enableNotificationsByDefault),
// asked later. White Noise asks the moment a new account's setup is done; peoples.chat asks once, after the account's first
// invite is shared or its first message sent, whichever comes first (#397), so that the question does not land on top of
// "Bring your people". docs/notifications.md, "Asking to notify".
import { deviceStorage } from "../../app/session";

/** The accounts (`accountIdHex`) that are new here and were not asked yet. Kept over a restart. */
export const questionOwedKey = "notifications.questionOwed";

function owed(): string[] {
  try {
    const value: unknown = JSON.parse(deviceStorage().getItem(questionOwedKey) ?? "[]");
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function keep(ids: string[]) {
  if (ids.length === 0) deviceStorage().removeItem(questionOwedKey);
  else deviceStorage().setItem(questionOwedKey, JSON.stringify(ids));
}

/** An account is new here: made here, or signed in with its key, a remote signer or another device. */
export function oweNotificationQuestion(accountIdHex: string) {
  const ids = owed();
  if (!ids.includes(accountIdHex)) keep([...ids, accountIdHex]);
}

/** Whether it was owed; it is not any more. */
export function settleNotificationQuestion(accountIdHex: string): boolean {
  const ids = owed();
  if (!ids.includes(accountIdHex)) return false;
  keep(ids.filter((id) => id !== accountIdHex));
  return true;
}

const listeners = new Set<() => void>();

/** The active account shared an invite or sent a message: the moment to ask, if it was not asked yet. */
export function sharedOrSent() {
  for (const listener of [...listeners]) listener();
}

/** Runs `listener` at each share or send, until the answer is called. */
export function onSharedOrSent(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
