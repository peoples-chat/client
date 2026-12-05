// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/TimelineDatePinning.swift
// Which day the timeline pins to its top, and how the next day's heading pushes it away.

/** The room above and below a heading's label. timeline.css has the same. */
export const headingPadding = 6;

export type HeadingPosition =
  | { type: "passed" }
  | { type: "approaching"; offset: number }
  | { type: "below" }
  | { type: "offscreenBelow" };

const isInline = (position: HeadingPosition | undefined) =>
  position?.type === "below" || position?.type === "approaching";

export interface PinnedDate {
  headingId: string;
  offset: number;
}

/** It fades over the gap above it, before its top can be cut off. */
export function pinnedOpacity(offset: number): number {
  const remaining = Math.min(1, Math.max(0, 1 + offset / headingPadding));
  return remaining * remaining * (3 - 2 * remaining);
}

/** `top` is where the heading's row starts, from the top of the viewport. */
export function headingPosition(top: number, height: number, viewportHeight = Number.POSITIVE_INFINITY, isFirst = false): HeadingPosition {
  if (!Number.isFinite(top) || !Number.isFinite(height) || height <= 0) return { type: "below" };
  if (top + headingPadding >= viewportHeight) return { type: "offscreenBelow" };
  // The first label has none before it to push away: it hands over when the label itself leaves.
  if (isFirst) return { type: top + height - headingPadding <= 0 ? "passed" : "below" };
  if (top <= 0) return { type: "passed" };
  if (top < height) return { type: "approaching", offset: top - height };
  return { type: "below" };
}

/** `topRowHeadingId` is the heading of the day the topmost visible message belongs to. */
export function pinnedDate(
  orderedIds: readonly string[],
  positions: ReadonlyMap<string, HeadingPosition>,
  topRowHeadingId: string | null = null,
  dayOf: (headingId: string) => number | undefined = () => undefined,
): PinnedDate | null {
  if (orderedIds[0] !== undefined && isInline(positions.get(orderedIds[0]))) return null;

  // The protocol's order can come back to a day: choose a row, not the latest date.
  const current = topRowHeadingId === null ? -1 : orderedIds.indexOf(topRowHeadingId);
  let index: number;
  if (current >= 0 && topRowHeadingId !== null) {
    const position = positions.get(topRowHeadingId);
    index = position === undefined || position.type === "passed" ? current : current - 1;
  } else {
    index = orderedIds.map((id) => positions.get(id)?.type).lastIndexOf("passed");
  }
  const candidate = orderedIds[index];
  if (candidate === undefined) return null;

  const day = dayOf(candidate);
  for (const [id, position] of positions) {
    if ((id === candidate || (day !== undefined && dayOf(id) === day)) && isInline(position)) return null;
  }
  for (const id of orderedIds.slice(index + 1)) {
    const position = positions.get(id);
    if (position?.type === "approaching") return { headingId: candidate, offset: position.offset };
  }
  return { headingId: candidate, offset: 0 };
}
