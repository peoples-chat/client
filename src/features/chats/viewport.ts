// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatListViewport.swift
// Which rows of the list are drawn, and where it is scrolled to when its window is replaced. Every row has the same
// height, so a row's place is known without drawing it. Distances are in px from the top of the first row.
import type { ChatListAnchorOutcome } from "../../backend/backend";

export interface Viewport {
  /** Negative above the first row, where the list's own buttons are. */
  scrollTop: number;
  height: number;
  rowHeight: number;
}

/** Rows drawn beyond each edge, so that scrolling and Tab find them ready. */
const overscan = 6;

export interface RowRange {
  /** The first row, and the one after the last. */
  start: number;
  end: number;
}

/** The rows at least partly on screen. */
export function visibleRange({ scrollTop, height, rowHeight }: Viewport, count: number): RowRange {
  const start = Math.min(Math.max(0, Math.floor(scrollTop / rowHeight)), count);
  const end = Math.min(Math.max(start, Math.ceil((scrollTop + height) / rowHeight)), count);
  return { start, end };
}

export function drawnRange(viewport: Viewport, count: number): RowRange {
  const { start, end } = visibleRange(viewport, count);
  return { start: Math.max(0, start - overscan), end: Math.min(count, end + overscan) };
}

/** The row the user looks at: the topmost one on screen. */
export function visibleAnchor(viewport: Viewport, ids: readonly string[]): string | undefined {
  const { start, end } = visibleRange(viewport, ids.length);
  return start < end ? ids[start] : undefined;
}

/**
 * Where to scroll when `before` becomes `after`, so that the row the user looks at stays where it was on screen; when it
 * left, the row the window was read around. They differ until the window is told where the user scrolled to: a chat that
 * leaves between the two must not move what is on screen. `null` leaves it.
 */
export function restoredScroll(
  viewport: Viewport,
  before: readonly string[],
  after: readonly string[],
  anchor: ChatListAnchorOutcome,
  topRequested: boolean,
): number | null {
  if (anchor.type === "reset") return 0;
  if (anchor.type === "top" && topRequested) return 0;
  const { scrollTop, rowHeight } = viewport;
  // At the very top of the whole list it stays there, so that what is new is seen.
  if (anchor.type === "top" && scrollTop <= 0) return null;
  const place = (id: string) => before.indexOf(id) * rowHeight - scrollTop;
  const visible = visibleAnchor(viewport, before);
  const visibleStays = visible !== undefined && after.includes(visible);
  const kept = visibleStays || anchor.type === "top" ? visible : anchor.groupIdHex;
  if (kept === undefined) return null;
  const index = after.indexOf(kept);
  if (index < 0) return null;
  // A row that takes the place of the one that left gets its place on screen.
  const stays = visibleStays || (anchor.type !== "recovered" && before.includes(kept));
  const offset = stays ? place(kept) : visible === undefined ? 0 : place(visible);
  // Not clamped at the first row: above it are the list's own rows (the Archived row, #978), and the browser stops at the top.
  return index * rowHeight - offset;
}
