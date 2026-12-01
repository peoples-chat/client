// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/MarkdownTimestampFormatter.swift and
// whitenoise-ios/whitenoise-ios/Core/MarkdownTimestampRefresh.swift
// The moments a message names (`<t:…>`), as this device writes them, and when a relative one reads differently.
import type { MarkdownInline } from "../../../backend/backend";

export type TimestampStyle = Extract<MarkdownInline, { type: "timestamp" }>["style"];

/** The clock, locale and time zone a message is written with. No time zone is the device's. */
export interface TimestampContext {
  now: number;
  locale: string;
  timeZone?: string;
}

/** Within years of four digits in every time zone. */
const earliest = -62_135_510_400n;
const latest = 253_402_214_399n;

const tokens: Record<TimestampStyle, string> = {
  shortTime: "t",
  longTime: "T",
  shortDate: "d",
  longDate: "D",
  shortDateTime: "f",
  longDateTime: "F",
  compactDateTime: "s",
  compactDateTimeSeconds: "S",
  relative: "R",
};

const numericDate = { year: "numeric", month: "numeric", day: "numeric" } as const;
const shortTime = { hour: "numeric", minute: "2-digit" } as const;

const formats: Record<Exclude<TimestampStyle, "relative">, Intl.DateTimeFormatOptions> = {
  shortTime: { timeStyle: "short" },
  longTime: { timeStyle: "medium" },
  shortDate: numericDate,
  longDate: { dateStyle: "long" },
  shortDateTime: { dateStyle: "long", timeStyle: "short" },
  longDateTime: { dateStyle: "full", timeStyle: "short" },
  compactDateTime: { ...numericDate, ...shortTime },
  compactDateTimeSeconds: { ...numericDate, ...shortTime, second: "2-digit" },
};

/** The moment in seconds; `null` for one no calendar can show. */
export function renderableSeconds(unixSeconds: string): number | null {
  if (!/^-?\d{1,20}$/.test(unixSeconds)) return null;
  const seconds = BigInt(unixSeconds);
  return seconds >= earliest && seconds <= latest ? Number(seconds) : null;
}

/** One of no calendar stays as it was written. */
export const literalToken = (unixSeconds: string, style: TimestampStyle) => `<t:${unixSeconds}:${tokens[style]}>`;

export function timestampText(unixSeconds: string, style: TimestampStyle, context: TimestampContext): string {
  const seconds = renderableSeconds(unixSeconds);
  if (seconds === null) return literalToken(unixSeconds, style);
  if (style === "relative") return relativeText(seconds, context);
  return new Intl.DateTimeFormat(context.locale, { ...formats[style], timeZone: context.timeZone }).format(seconds * 1000);
}

/** For text that is not refreshed: a relative moment would go stale. */
export const staticTimestampText = (unixSeconds: string, style: TimestampStyle, context: TimestampContext) =>
  timestampText(unixSeconds, style === "relative" ? "shortDateTime" : style, context);

/** The whole moment with its weekday, whatever is shown of it. */
export const spokenTimestamp = (unixSeconds: string, context: TimestampContext) =>
  timestampText(unixSeconds, "longDateTime", context);

const day = 86_400;

/** In the largest whole unit. */
function relativeText(seconds: number, { now, locale }: TimestampContext): string {
  const delta = seconds - now / 1000;
  const distance = Math.abs(delta);
  const sign = delta < 0 ? -1 : 1;
  const say = (size: number, unit: Intl.RelativeTimeFormatUnit) =>
    new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(sign * Math.floor(distance / size), unit);
  if (distance < 60) return say(1, "second");
  if (distance < 3600) return say(60, "minute");
  if (distance < day) return say(3600, "hour");
  if (distance < 7 * day) return say(day, "day");
  const months = wholeMonths(Math.min(seconds * 1000, now), Math.max(seconds * 1000, now));
  if (months < 1) return say(7 * day, "week");
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  return months < 12 ? relative.format(sign * months, "month") : relative.format(sign * Math.floor(months / 12), "year");
}

function wholeMonths(from: number, to: number): number {
  const [start, end] = [new Date(from), new Date(to)];
  const months = (end.getFullYear() - start.getFullYear()) * 12 + end.getMonth() - start.getMonth();
  const passed = new Date(from);
  passed.setMonth(passed.getMonth() + months);
  return passed.getTime() > to ? months - 1 : months;
}

function stepOf(distance: number): number {
  if (distance < 60) return 10;
  if (distance < 3600) return 60;
  return distance < 30 * day ? 3600 : day;
}

/** Just past the change. */
const margin = 0.5;

/** How long until one of the relative moments reads differently, in milliseconds. */
export function nextRefresh(moments: readonly number[], now: number): number | null {
  if (moments.length === 0) return null;
  const waits = moments.map((seconds) => {
    const delta = seconds - now / 1000;
    const distance = Math.abs(delta);
    // The distance of a moment to come shrinks: the unit is the one just below it.
    const step = stepOf(delta > 0 ? distance - 1e-6 : distance);
    const rest = distance % step;
    const wait = (delta > 0 ? rest : step - rest) + margin;
    if (distance < day) return wait;
    const midnight = new Date(now);
    midnight.setHours(24, 0, 0, 0);
    return Math.min(wait, (midnight.getTime() - now) / 1000 + margin);
  });
  return Math.max(1, Math.min(...waits)) * 1000;
}

/** The app's language in the device's region, with the device's 12 or 24 hours. */
export function displayLocale(appLocale: string, deviceLocale: string): string {
  try {
    const app = new Intl.Locale(appLocale);
    const device = new Intl.Locale(deviceLocale);
    if (app.baseName === device.baseName) return deviceLocale;
    const { hourCycle } = new Intl.DateTimeFormat(deviceLocale, { hour: "numeric" }).resolvedOptions();
    return new Intl.Locale(appLocale, { region: app.region ?? device.region, hourCycle }).toString();
  } catch {
    return appLocale;
  }
}
