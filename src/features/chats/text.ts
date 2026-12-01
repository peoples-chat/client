// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/ContentSanitizer.swift (compactSingleLine, displayName, groupName)
// What others wrote, made safe for one line: names, previews, group names.

const scalarBudget = 8;

/** The bidirectional controls, zero-width space, BOM, line and paragraph separator. */
const isSpoofing = (code: number) =>
  code === 0x200e ||
  code === 0x200f ||
  (code >= 0x202a && code <= 0x202e) ||
  (code >= 0x2066 && code <= 0x2069) ||
  [0x061c, 0x200b, 0xfeff, 0x2028, 0x2029].includes(code);

/** Letters that are blank. */
const isBlank = (code: number) => [0x115f, 0x1160, 0x3164, 0xffa0, 0x2800].includes(code);

const filtered = (text: string, keeps: (character: string, code: number) => boolean) =>
  [...text].filter((character) => keeps(character, character.codePointAt(0) ?? 0)).join("");

const safe = (text: string) =>
  filtered(text, (character, code) => /[\t\n\r]/.test(character) || !(/\p{Cc}/u.test(character) || isSpoofing(code)));

const visible = (text: string) => filtered(text, (character, code) => !/\p{Cf}/u.test(character) && !isBlank(code));

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function bounded(text: string, maxGraphemes: number): string {
  let kept = "";
  let count = 0;
  for (const { segment } of graphemes.segment(text)) {
    if (count === maxGraphemes) break;
    kept += segment;
    count += 1;
  }
  // A single grapheme can be made of any number of combining characters.
  return [...kept].slice(0, maxGraphemes * scalarBudget).join("");
}

/** One line of visible text. `null` when nothing is left. */
export function singleLine(raw: string | null | undefined, maxLength: number): string | null {
  if (!raw) return null;
  const line = safe(raw).split(/\s+/u).filter(Boolean).join(" ");
  return bounded(visible(bounded(line, maxLength)), maxLength) || null;
}

export const personName = (raw: string | null | undefined) => singleLine(raw, 80);
export const groupName = (raw: string | null | undefined) => singleLine(raw, 100);
export const previewLine = (raw: string | null | undefined) => singleLine(raw, 140);
