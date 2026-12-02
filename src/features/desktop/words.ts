// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/WorkspaceState+Notifications.swift
// (localNotificationRequest: the receiving account's nickname for the sender goes before the sender's own name)
// A notification the back end decided on, in the words of the language in use.
import type { NotificationName, NotificationPresentation, NotificationText, ShownNotification } from "../../backend/backend";
import { notificationText } from "../notifications/text";
import { storedNickname } from "../profile/nicknames";
import type { Translate } from "../../i18n";

const sameName = (a: NotificationName, b: NotificationName) => JSON.stringify(a) === JSON.stringify(b);

/** The text with every mention of `sender` named `nickname`. */
function renamed(text: NotificationText, sender: NotificationName, nickname: NotificationName): NotificationText {
  const replace = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(replace);
    if (value === null || typeof value !== "object") return value;
    if ("kind" in value && sameName(value as NotificationName, sender)) return nickname;
    return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, replace(part)]));
  };
  return replace(text) as NotificationText;
}

export function wordNotification(
  presentation: NotificationPresentation,
  t: Translate,
  nickname: (owner: string, contact: string) => string | null = storedNickname,
): ShownNotification {
  let { title, body } = presentation;
  const { senderName, senderAccountIdHex, accountIdHex } = presentation;
  const given = senderName && senderAccountIdHex ? nickname(accountIdHex, senderAccountIdHex)?.trim() : null;
  if (senderName && given) {
    const named: NotificationName = { kind: "name", text: given };
    title = renamed(title, senderName, named);
    body = renamed(body, senderName, named);
  }
  return { identifier: presentation.identifier, title: notificationText(title, t), body: notificationText(body, t) };
}
