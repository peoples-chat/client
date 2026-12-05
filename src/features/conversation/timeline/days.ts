// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationDaySectionProjectionCache.swift,
// TimelineItem.swift (sortTimestamp) and ChatSurfacePresentation.swift (ConversationDateHeader: the wording of a day)
import type { ConversationMessage, TimelineMessageRecord } from "../../../backend/backend";
import type { Translate } from "../../../i18n";

export interface DayHeading {
  /** The message it stands above. */
  id: string;
  /** The start of the day, in this device's time zone. */
  day: number;
}

export interface DayHeadings {
  /** In the order of the timeline, which can come back to a day. */
  headings: DayHeading[];
  byMessage: ReadonlyMap<string, DayHeading>;
  /** The heading each message is under. */
  headingOf: ReadonlyMap<string, DayHeading>;
}

/** Seconds. No later than this device saw the message: a wrong clock cannot put it in the future. */
export function timestampOf({ timelineAt, receivedAt }: Pick<TimelineMessageRecord, "timelineAt" | "receivedAt">): number {
  return receivedAt > 0 ? Math.min(timelineAt, receivedAt) : timelineAt;
}

export function startOfDay(milliseconds: number): number {
  return new Date(milliseconds).setHours(0, 0, 0, 0);
}

function daysBefore(day: number, count: number): number {
  const date = new Date(day);
  date.setDate(date.getDate() - count);
  // Not every day starts at midnight: the clock can skip it.
  return startOfDay(date.getTime());
}

export function nextDay(milliseconds: number): number {
  return daysBefore(startOfDay(milliseconds), -1);
}

export function dayHeadings(messages: readonly ConversationMessage[], today: number): DayHeadings {
  const headings: DayHeading[] = [];
  const headingOf = new Map<string, DayHeading>();
  let current: DayHeading | undefined;
  for (const { timeline } of messages) {
    const day = Math.min(today, startOfDay(timestampOf(timeline) * 1000));
    if (current?.day !== day) {
      current = { id: timeline.messageIdHex, day };
      headings.push(current);
    }
    headingOf.set(timeline.messageIdHex, current);
  }
  return { headings, byMessage: new Map(headings.map((heading) => [heading.id, heading])), headingOf };
}

/** Whole calendar months. From 31 August, six have passed on the last day of February. */
function hasPassedMonths(from: number, count: number, now: number): boolean {
  const date = new Date(from);
  const dayOfMonth = date.getDate();
  date.setMonth(date.getMonth() + count);
  if (date.getDate() !== dayOfMonth) date.setDate(0);
  return date.getTime() <= now;
}

/** Of a moment, for a heading the start of its day. The months are counted up to now, not up to the start of today. */
export function dayLabel(moment: number, now: number, locale: string, t: Translate): string {
  const day = startOfDay(moment);
  const today = startOfDay(now);
  if (day >= today) return t("timeline.today");
  if (day === daysBefore(today, 1)) return t("timeline.yesterday");
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    ...(hasPassedMonths(moment, 6, now) ? { year: "numeric" } : { weekday: "short" }),
  }).format(moment);
}
