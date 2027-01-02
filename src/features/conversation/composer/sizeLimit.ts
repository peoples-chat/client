// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/OutgoingSendSizeRejection.swift and
// whitenoise-ios/Shared/ContentSanitizer.swift (maxMessageLength). Attachments come with their composer.
import type { Translate } from "../../../i18n";

/**
 * Characters as the reader counts them, for what is shown while the user types: the core's `limits.messageLengthMaximum`
 * (`MAX_MESSAGE_LENGTH` in core/crates/domain/src/conversation/outgoing.rs), which refuses a longer text with
 * `MessageTooLong` and never shortens it.
 */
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

/** What is said of a text that is too long: it stays where it was written, to be shortened. */
export function sizeNotice(t: Translate): { title: string; message: string } {
  return { title: t("composer.too-long"), message: t("composer.too-long-restored") };
}
