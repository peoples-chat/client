// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (ConversationChromePresentation,
// ConversationHeaderSecondary), ConversationViewModel.swift (displaySubtitle) and Group/GroupRetentionPresentation.swift
// (compactLabel)
// The line under the title of an open conversation. The whole decision is here, so it can be tested without a screen.
import type { Translate } from "../../i18n";

/** "Just you" or "5 members". A chat of two shows the other's name only. */
export function memberSubtitle(memberCount: number | null, direct: boolean, t: Translate): string | null {
  if (direct || memberCount === null) return null;
  return memberCount === 0 ? t("chats.header-just-you") : t("chats.header-members", { count: memberCount });
}

export type HeaderSecondary =
  | { type: "connecting" }
  | { type: "retention"; seconds: number; subtitle: string | null }
  /** `encrypted`: a chat of two has no members to count, and says what keeps it private. */
  | { type: "subtitle"; subtitle: string | null; encrypted?: boolean };

/** While the runtime starts again the header says so, in place of the members; then the timer of messages that disappear. */
export function headerSecondary({
  warmingUp,
  subtitle,
  retentionSeconds,
  encrypted = false,
}: {
  warmingUp: boolean;
  subtitle: string | null;
  retentionSeconds: number;
  encrypted?: boolean;
}): HeaderSecondary {
  if (warmingUp) return { type: "connecting" };
  if (retentionSeconds > 0) return { type: "retention", seconds: retentionSeconds, subtitle };
  return { type: "subtitle", subtitle, ...(encrypted && subtitle === null && { encrypted }) };
}

const week = 7 * 86_400;

const short = (value: number, unit: "week" | "day" | "hour" | "minute" | "second", locale: string) =>
  new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "narrow" }).format(value);

/** "1w", "8h", "1h 30m": whole weeks as weeks, else the two largest of days, hours, minutes and seconds. */
export function compactRetention(seconds: number, locale: string): string {
  if (seconds > 0 && seconds % week === 0) return short(seconds / week, "week", locale);
  const units = [
    ["day", Math.floor(seconds / 86_400)],
    ["hour", Math.floor((seconds % 86_400) / 3600)],
    ["minute", Math.floor((seconds % 3600) / 60)],
    ["second", seconds % 60],
  ] as const;
  const shown = units.filter(([, value]) => value > 0).slice(0, 2);
  if (shown.length === 0) return short(0, "second", locale);
  return shown.map(([unit, value]) => short(value, unit, locale)).join(" ");
}
