// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/WorkspaceState+GlobalMessageSearch.swift
// (GlobalMessageSearchText) and whitenoise-mac/whitenoise-mac/Core/PeerDisplayText.swift (strippingBidiControls)
// How a query is cut into words, and how a message's text is matched against them and shown.
import type { TimelineMessageRecord } from "../../backend/backend";

const SNIPPET_LEAD = 32;
const SNIPPET_MATCH = 96;
const SNIPPET_TAIL = 160;

/** Letters, marks and digits make a word; everything else is between words. */
const wordCharacter = /[\p{L}\p{M}\p{N}]/u;

/** The kind of a chat message: the only rows a search looks at. */
export const CHAT_MESSAGE_KIND = 9;

/** Composed and in lower case, as a query is folded. */
const normalize = (text: string) => text.normalize("NFC").toLowerCase();

/** The words of a query, folded. None when it has no letter or digit. */
export function tokens(query: string): string[] {
  const words: string[] = [];
  let current = "";
  for (const character of normalize(query)) {
    if (wordCharacter.test(character)) current += character;
    else if (current) {
      words.push(current);
      current = "";
    }
  }
  if (current) words.push(current);
  return words;
}

/** A message's text folded once, so that each keystroke only looks for substrings. */
export const searchableText = normalize;

/** Whether folded text has every word, in the order of the query. */
export function matchesSearchable(folded: string, words: readonly string[]): boolean {
  if (words.length === 0) return false;
  let from = 0;
  for (const word of words) {
    const at = folded.indexOf(word, from);
    if (at < 0) return false;
    from = at + word.length;
  }
  return true;
}

export const matches = (text: string, words: readonly string[]) => matchesSearchable(searchableText(text), words);

/** Rows that still stand and that a person wrote: no system rows, nothing deleted or that did not reach the group. */
export function isSearchableRecord(record: TimelineMessageRecord): boolean {
  return (
    record.kind === CHAT_MESSAGE_KIND && !record.deleted && record.invalidationStatus === null && record.messageIdHex !== ""
  );
}

/** Text written in another direction can turn what is around it; a name from a peer has none of that. */
export function stripBidiControls(text: string): string {
  return text.replace(/[؜‎‏‪-‮⁦-⁩]/g, "");
}

/** The part of a message around its first match: the match itself is marked by whoever shows it. */
export interface Snippet {
  leading: string;
  match: string;
  trailing: string;
}

/** Without case, accents or width, one code point at a time, with where each came from. */
function folded(text: string): { text: string; origins: number[] } {
  let out = "";
  const origins: number[] = [];
  const points = Array.from(text);
  points.forEach((point, index) => {
    const plain = point.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
    out += plain;
    for (let unit = 0; unit < plain.length; unit += 1) origins.push(index);
  });
  return { text: out, origins };
}

const ellipsis = "…";

export function snippet(text: string, words: readonly string[]): Snippet {
  const flat = stripBidiControls(text).replace(/[\r\n\t]+/g, " ");
  const points = Array.from(flat);
  const first = words[0];
  const haystack = folded(flat);
  const needle = first === undefined ? "" : folded(first).text;
  const at = needle ? haystack.text.indexOf(needle) : -1;
  if (at < 0) {
    const shown = points.slice(0, SNIPPET_TAIL).join("");
    return { leading: points.length > SNIPPET_TAIL ? shown + ellipsis : shown, match: "", trailing: "" };
  }
  const start = haystack.origins[at] ?? 0;
  const end = (haystack.origins[at + needle.length - 1] ?? start) + 1;
  const leadStart = Math.max(0, start - SNIPPET_LEAD);
  const tailEnd = Math.min(points.length, end + SNIPPET_TAIL);
  const matchEnd = Math.min(end, start + SNIPPET_MATCH);
  return {
    leading: (leadStart === 0 ? "" : ellipsis) + points.slice(leadStart, start).join(""),
    match: points.slice(start, matchEnd).join(""),
    trailing:
      (matchEnd === end ? "" : ellipsis) + points.slice(end, tailEnd).join("") + (tailEnd === points.length ? "" : ellipsis),
  };
}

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

/** As `folded`, with the origins in UTF-16 units of the text, as the DOM counts. */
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
