// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/WorkspaceState+Notifications.swift
// (localNotificationRequest)
// A notification the back end decided on, in the words of the language in use. Its names are chosen: the receiving
// account's nickname for a sender is in it already (core/crates/domain/src/notify/desktop.rs).
import type { NotificationText, ShownNotification } from "../../backend/backend";
import { notificationText } from "../notifications/text";
import type { Translate } from "../../i18n";

/** What is due, as the core gives it (`desktopNotificationDue`). */
export interface DueNotification {
  identifier: string;
  title: NotificationText;
  body: NotificationText;
}

export function wordNotification({ identifier, title, body }: DueNotification, t: Translate): ShownNotification {
  return { identifier, title: notificationText(title, t), body: notificationText(body, t) };
}
