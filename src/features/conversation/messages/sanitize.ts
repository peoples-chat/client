// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/ContentSanitizer.swift (textRun, messageBody, reactionEmoji,
// relayDisplayLine)
// What others wrote, made safe to show: nothing that hides or turns around the text beside it.

export const maxMessageLength = 8000;
export const scalarBudget = 8;

/** Controls but tab and line breaks, the bidirectional controls, zero-width space, BOM, line and paragraph separator. */
const unsafe = /(?![\t\n\r])\p{Cc}|[\u{200e}\u{200f}\u{202a}-\u{202e}\u{2066}-\u{2069}\u{61c}\u{200b}\u{feff}\u{2028}\u{2029}]/gu;

/** The other characters nobody sees: format characters, and letters that are blank. */
const invisible = /\p{Cf}|[\u{115f}\u{1160}\u{3164}\u{ffa0}\u{2800}]/gu;

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Text without controls is one grapheme for each of its characters, but for CR LF. */
const isAscii = (text: string) => /^[\n\t\x20-\x7e]*$/.test(text);

/** The first `max` graphemes, how many there are, and whether something was left out. */
export function graphemePrefix(text: string, max: number): { text: string; count: number; cut: boolean } {
  if (max <= 0) return { text: "", count: 0, cut: text !== "" };
  if (isAscii(text)) {
    const kept = text.slice(0, max);
    return { text: kept, count: kept.length, cut: kept.length < text.length };
  }
  let count = 0;
  for (const { index } of segmenter.segment(text)) {
    if (count === max) return { text: text.slice(0, index), count, cut: true };
    count += 1;
  }
  return { text, count, cut: false };
}

/** From the end. */
export function graphemeSuffix(text: string, count: number): string {
  return [...segmenter.segment(text)]
    .slice(-count)
    .map(({ segment }) => segment)
    .join("");
}

/** The first `max` characters as Unicode counts them, without reading the rest. */
export function scalarPrefix(text: string, max: number): { text: string; cut: boolean } {
  if (text.length <= max) return { text, cut: false };
  let end = 0;
  for (let count = 0; count < max && end < text.length; count += 1) {
    end += (text.codePointAt(end) ?? 0) > 0xffff ? 2 : 1;
  }
  return { text: text.slice(0, end), cut: end < text.length };
}

export const textRun = (raw: string) => raw.replace(unsafe, "");

function bounded(text: string, max: number): string {
  return scalarPrefix(graphemePrefix(text, max).text, max * scalarBudget).text;
}

/** A message without Markdown: several lines, with at most one blank one in a row. */
export function messageBody(raw: string): string {
  const text = textRun(raw)
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return bounded(text, maxMessageLength);
}

export const reactionEmoji = (raw: string) => bounded(textRun(raw).trim(), 8);

/** An address has no use for characters nobody sees. */
export function addressLine(raw: string): string | null {
  const line = textRun(raw).split(/\s+/u).filter(Boolean).join(" ");
  return line.replace(invisible, "") || null;
}

/** With the middle left out. */
export function elided(text: string, max: number): string {
  if (graphemePrefix(text, max).cut === false) return text;
  const head = Math.floor(max / 2);
  return `${graphemePrefix(text, head).text}…${graphemeSuffix(text, max - head - 1)}`;
}
