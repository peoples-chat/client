// SPDX-License-Identifier: AGPL-3.0-only
// What the rows of the call log say (boards 1.7.1 and 2.1.6). White Noise has no calls; the times are those of its chat list
// (whitenoise-ios/whitenoise-ios/Core/RelativeTime.swift, by way of chats/relativeTime.ts).
import type { CallLogEntry } from "../../../backend/backend";
import type { MessageKey, Translate } from "../../../i18n";
import type { IconName } from "../../../ui";
import { chatListTime } from "../../chats/relativeTime";

/** Red in the list and counted by the Missed chip. */
export const isMissed = (entry: Pick<CallLogEntry, "outcome">) => entry.outcome === "missed";

/** The arrow of a row: up and right for one's own call, down and left for one that came in. */
export const directionIcon = (entry: Pick<CallLogEntry, "direction">): IconName =>
  entry.direction === "outgoing" ? "arrow-up-right" : "arrow-down-left";

/** The second line of a row of the list (1.7.1): Outgoing, Incoming, Missed, Declined, or a group's. */
export function listLabel(entry: Pick<CallLogEntry, "direction" | "outcome">, group: boolean, t: Translate): string {
  const key: MessageKey = isMissed(entry)
    ? group
      ? "calls.log-missed-group"
      : "calls.log-missed"
    : entry.outcome === "declined"
      ? "calls.log-declined"
      : entry.direction === "outgoing"
        ? group
          ? "calls.log-outgoing-group"
          : "calls.log-outgoing"
        : group
          ? "calls.log-incoming-group"
          : "calls.log-incoming";
  return t(key);
}

/** A row of the desktop's Recent calls (2.1.6): "Outgoing voice call", "Missed video call", … */
export function detailLabel(entry: Pick<CallLogEntry, "direction" | "outcome" | "video">, t: Translate): string {
  const kind = entry.video ? "video" : "voice";
  if (isMissed(entry)) return t(`calls.log-missed-${kind}`);
  if (entry.outcome === "declined") return t(`calls.log-declined-${kind}`);
  return t(entry.direction === "outgoing" ? `calls.log-outgoing-${kind}` : `calls.log-incoming-${kind}`);
}

/** When, in a row of the list: the time today, Yesterday, the weekday, or the date, as a chat's row. */
export const listTime = (startedAtMs: number, now: Date, locale: string, t: Translate) =>
  chatListTime(startedAtMs / 1000, now, locale, t);

/** When, in the Recent calls: "Today 13:10", "Yesterday 08:15", "18 Nov 19:02". */
export function detailTime(startedAtMs: number, now: Date, locale: string, t: Translate): string {
  const date = new Date(startedAtMs);
  const time = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "numeric" }).format(date);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === now.toDateString()) return t("calls.log-today-at", { time });
  if (date.toDateString() === yesterday.toDateString()) return t("calls.log-yesterday-at", { time });
  const day = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
  return t("calls.log-day-at", { day, time });
}

/** How long a taken call lasted: "45 s", "12 min", "1 h 5 min". Nothing for one that was not taken. */
export function durationLabel(durationSecs: number | null | undefined, t: Translate): string {
  if (durationSecs == null) return "";
  if (durationSecs < 60) return t("calls.log-seconds", { count: durationSecs });
  const minutes = Math.round(durationSecs / 60);
  if (minutes < 60) return t("calls.log-minutes", { count: minutes });
  return t("calls.log-hours", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}
