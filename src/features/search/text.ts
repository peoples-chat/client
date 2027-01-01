// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/WorkspaceState+GlobalMessageSearch.swift
// (GlobalMessageSearchText: how text is folded to find the words)
// Where the words of a search are in the text the conversation shows, to mark them. The core cuts the query into words
// and matches the messages (core/crates/domain/src/conversation/search/).

/** The kind of a chat message: the only rows the links of the library look at. */
export const CHAT_MESSAGE_KIND = 9;

/** Where the words of a query are in a text, as ranges of UTF-16 units, for marking them where it is shown. */
export function matchRanges(text: string, words: readonly string[]): [number, number][] {
  const haystack = foldedUnits(text);
  const ranges: [number, number][] = [];
  for (const word of words) {
    const needle = foldedUnits(word).text;
    if (!needle) continue;
    let from = 0;
    for (;;) {
      const at = haystack.text.indexOf(needle, from);
      if (at < 0) break;
      const start = haystack.origins[at] ?? 0;
      const last = haystack.origins[at + needle.length - 1] ?? start;
      ranges.push([start, last + (text.codePointAt(last)! > 0xffff ? 2 : 1)]);
      from = at + needle.length;
    }
  }
  return ranges.sort((a, b) => a[0] - b[0]);
}

/** Without case, accents or width, one code point at a time, with the UTF-16 unit each came from, as the DOM counts. */
function foldedUnits(text: string): { text: string; origins: number[] } {
  let out = "";
  const origins: number[] = [];
  let offset = 0;
  for (const point of text) {
    const plain = point.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
    out += plain;
    for (let unit = 0; unit < plain.length; unit += 1) origins.push(offset);
    offset += point.length;
  }
  return { text: out, origins };
}
