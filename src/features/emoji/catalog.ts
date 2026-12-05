// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/EmojiPicker.swift (EmojiCatalogEntry,
// EmojiCatalogSearch, EmojiCategory, EmojiPickerModel). catalog.json is White Noise's emoji.json, unchanged.
// The emoji there are to pick: their names, groups and search.

export interface CatalogEntry {
  emoji: string;
  name: string;
  group: number;
  keywords: string[];
}

interface Indexed extends CatalogEntry {
  lowerName: string;
  lowerKeywords: string[];
}

export type Catalog = readonly Indexed[];

/** The groups of the catalog, in its order, with an emoji that stands for each. */
export const categories = [
  { id: 0, glyph: "😀" },
  { id: 1, glyph: "🧑" },
  { id: 2, glyph: "🐾" },
  { id: 3, glyph: "🍴" },
  { id: 4, glyph: "🚗" },
  { id: 5, glyph: "⚽" },
  { id: 6, glyph: "💡" },
  { id: 7, glyph: "❤️" },
  { id: 8, glyph: "🏳️" },
] as const;

export const searchLimit = 120;

export function indexed(raw: readonly { e: string; n: string; g: number; k: string[] }[]): Catalog {
  return raw.map(({ e, n, g, k }) => ({
    emoji: e,
    name: n,
    group: g,
    keywords: k,
    lowerName: n.toLowerCase(),
    lowerKeywords: k.map((keyword) => keyword.toLowerCase()),
  }));
}

let loading: Promise<Catalog> | null = null;

/** Loaded once, when a picker first needs it. A failure is tried again by the next picker. */
export function loadCatalog(): Promise<Catalog> {
  loading ??= import("./catalog.json?raw").then(({ default: raw }) => indexed(JSON.parse(raw))).catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
}

/**
 * Entries whose name or keywords have every word of the query, best first: the whole name, then its start, a part of
 * it, a whole keyword, the start of a keyword. Ties in the order of names; at most `limit`.
 */
export function searchCatalog(entries: Catalog, query: string, limit = searchLimit): Catalog {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return entries;
  const scored: [Indexed, number][] = [];
  for (const entry of entries) {
    let score = 0;
    for (const term of terms) {
      if (entry.lowerName === term) score += 100;
      else if (entry.lowerName.startsWith(term)) score += 60;
      else if (entry.lowerName.includes(term)) score += 35;
      else if (entry.lowerKeywords.includes(term)) score += 25;
      else if (entry.lowerKeywords.some((keyword) => keyword.startsWith(term))) score += 12;
      else {
        score = -1;
        break;
      }
    }
    if (score >= 0) scored.push([entry, score]);
  }
  return scored
    .sort(([a, left], [b, right]) => right - left || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .slice(0, limit)
    .map(([entry]) => entry);
}
