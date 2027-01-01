// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/NotificationCoordinator.swift (enableNotificationsByDefault),
// asked later. White Noise asks the moment a new account's setup is done; peoples.chat asks once, after the account's first
// invite is shared or its first message sent, whichever comes first (#397), so that the question does not land on top of
// "Bring your people". A first invite ends on "Invite sent", which gives the reason before the system asks (#409, board
// 7.1.6). docs/notifications.md, "Asking to notify".
import { deviceStorage } from "../../app/deviceStorage";

/** The accounts (`accountIdHex`) that are new here and were not asked yet. Kept over a restart. */
export const questionOwedKey = "notifications.questionOwed";
/** The accounts that are new here and have not shared an invite yet: their first ends on "Invite sent" (#409). */
export const inviteSentOwedKey = "invites.sentOwed";

function owed(key: string): string[] {
  try {
    const value: unknown = JSON.parse(deviceStorage().getItem(key) ?? "[]");
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function keep(key: string, ids: string[]) {
  if (ids.length === 0) deviceStorage().removeItem(key);
  else deviceStorage().setItem(key, JSON.stringify(ids));
}

function owe(key: string, accountIdHex: string) {
  const ids = owed(key);
  if (!ids.includes(accountIdHex)) keep(key, [...ids, accountIdHex]);
}

function settle(key: string, accountIdHex: string): boolean {
  const ids = owed(key);
  if (!ids.includes(accountIdHex)) return false;
  keep(key, ids.filter((id) => id !== accountIdHex));
  return true;
}

/**
 * An account is new here: made here, or signed in with its key, a remote signer or another device. It is owed the question,
 * and its first invite ends on "Invite sent".
 */
export function oweNotificationQuestion(accountIdHex: string) {
  owe(questionOwedKey, accountIdHex);
  owe(inviteSentOwedKey, accountIdHex);
}

/** Whether the account is still to be asked. */
export function notificationQuestionOwed(accountIdHex: string): boolean {
  return owed(questionOwedKey).includes(accountIdHex);
}

/** Whether it was owed; it is not any more. */
export function settleNotificationQuestion(accountIdHex: string): boolean {
  return settle(questionOwedKey, accountIdHex);
}

/** Whether the account's first invite was still to end on "Invite sent"; it is not any more. */
export function settleInviteSent(accountIdHex: string): boolean {
  return settle(inviteSentOwedKey, accountIdHex);
}

/** What the account just did. */
export type SharedOrSent = "invite" | "message";

const listeners = new Set<(what: SharedOrSent) => void>();

/** The active account shared an invite or sent a message: the moment to ask, if it was not asked yet. */
export function sharedOrSent(what: SharedOrSent = "message") {
  for (const listener of [...listeners]) listener(what);
}

/** Runs `listener` at each share or send, until the answer is called. */
export function onSharedOrSent(listener: (what: SharedOrSent) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
