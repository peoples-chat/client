// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/SearchMatchHighlightStyle.swift
// Marks the words of a search in the message that is the current match: a fill behind the words only, never over the row,
// and without changing the font, so that no line breaks anew. Where the web view cannot mark text this way, nothing is.
import { useEffect } from "react";
import { matchRanges } from "./text";

const NAME = "search-match";

interface HighlightRegistry {
  set(name: string, highlight: unknown): void;
  delete(name: string): void;
}

function registry(): { highlights: HighlightRegistry; Highlight: new (...ranges: Range[]) => unknown } | null {
  const css = globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined;
  const Highlight = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
  return css?.highlights && Highlight ? { highlights: css.highlights, Highlight } : null;
}

/** The ranges of the words, as the core cut the query, in the text of an element. */
export function rangesIn(element: Element, words: readonly string[]): Range[] {
  if (words.length === 0) return [];
  const ranges: Range[] = [];
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? "";
    for (const [start, end] of matchRanges(text, words)) {
      const range = element.ownerDocument.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      ranges.push(range);
    }
  }
  return ranges;
}

export function useMatchHighlight(
  container: (() => HTMLElement | null) | undefined,
  messageId: string | null,
  words: readonly string[],
) {
  useEffect(() => {
    const api = registry();
    if (!api || !container || messageId === null) return;
    let frame = 0;
    const mark = () => {
      const row = container()?.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`);
      if (row) api.highlights.set(NAME, new api.Highlight(...rangesIn(row, words)));
      else api.highlights.delete(NAME);
    };
    // The row may come on screen after the jump: mark it again while the conversation changes.
    const root = container();
    const observer = root ? new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(mark);
    }) : null;
    observer?.observe(root as HTMLElement, { childList: true, subtree: true, characterData: true });
    mark();
    return () => {
      observer?.disconnect();
      cancelAnimationFrame(frame);
      api.highlights.delete(NAME);
    };
  }, [container, messageId, words]);
}
