// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/OutgoingSendSizeRejection.swift and
// whitenoise-ios/Shared/ContentSanitizer.swift (maxMessageLength). Attachments come with their composer.
import { commandErrorOf } from "../../../backend/backend";
import type { Translate } from "../../../i18n";

/** Characters as the reader counts them. Longer text is refused and never shortened. */
export const maxMessageLength = 8000;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** By how many characters the text as it would be sent, with its mentions, is too long. */
export function textOverage(text: string): number | null {
  // No character is shorter than one unit.
  if (text.length <= maxMessageLength) return null;
  let count = 0;
  for (const _ of graphemes.segment(text)) count += 1;
  return count > maxMessageLength ? count - maxMessageLength : null;
}

export const admitsText = (text: string) => textOverage(text) === null;

const markers = ["too large", "too big", "message too long", "content too long", "text too long"];

/** Whether MDK refused a send for its size. The details of an error are read here and never shown. */
export function isSizeRejection(error: unknown): boolean {
  const answered = commandErrorOf(error);
  if (!answered) return false;
  if (answered.code === "EventTooLarge") return answered.artifact === "applicationMessage";
  const details = "details" in answered && typeof answered.details === "string" ? answered.details.toLowerCase() : "";
  return markers.some((marker) => details.includes(marker));
}

export function sizeNotice(t: Translate, restored: boolean): { title: string; message: string } {
  return {
    title: t("composer.too-long"),
    message: t(restored ? "composer.too-long-restored" : "composer.too-long-kept"),
  };
}
