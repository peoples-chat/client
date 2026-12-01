// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/RelativeTime.swift (chatList)
import type { Translate } from "../../i18n";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** When a chat's last message came, for its row: now, minutes, the time today, yesterday, the weekday, or the date. */
export function chatListTime(timelineAt: number, now: Date, locale: string, t: Translate): string {
  const date = new Date(timelineAt * 1000);
  const age = now.getTime() - date.getTime();
  if (age < MINUTE) return t("chats.now");
  if (age < 60 * MINUTE) {
    const minutes = Math.trunc(age / MINUTE);
    return new Intl.NumberFormat(locale, { style: "unit", unit: "minute", unitDisplay: "narrow" }).format(minutes);
  }
  if (sameDay(date, now)) return new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "numeric" }).format(date);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) return t("chats.yesterday");
  if (age < 7 * DAY) return new Intl.DateTimeFormat(locale, { weekday: "long" }).format(date);
  const sameYear = date.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(date);
}
