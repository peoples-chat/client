// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/TimelineDownArrowStops.swift
// The down arrow goes to the end in steps: the message whose quote was tapped, the first unread one, the latest.
import type { TimelineMessageRecord } from "../../../backend/backend";

/** MDK's order of the history (`canonical_timeline_order_key`): the time alone goes back and forth across epochs. */
export type OrderKey = readonly [rank: number, primary: bigint, phase: number, at: number, messageIdHex: string];

export const groupSystemKind = 1210;

export function orderKey(
  row: Pick<TimelineMessageRecord, "sourceMessageIdHex" | "sourceEpoch" | "kind" | "timelineAt" | "messageIdHex">,
): OrderKey {
  const { sourceMessageIdHex, sourceEpoch, kind, timelineAt, messageIdHex } = row;
  // Own messages that were not delivered stay at the end.
  const rank = sourceEpoch !== null ? 1 : sourceMessageIdHex === null ? 2 : 0;
  // What MDK recorded of the group comes first in its epoch.
  const phase = kind === groupSystemKind && sourceMessageIdHex === null && sourceEpoch !== null ? 0 : 1;
  return [rank, BigInt(sourceEpoch ?? timelineAt), phase, phase === 0 ? 0 : timelineAt, messageIdHex];
}

export function compareKeys(a: OrderKey, b: OrderKey): number {
  for (let index = 0; index < a.length; index += 1) {
    const [one, other] = [a[index], b[index]];
    if (one !== undefined && other !== undefined && one !== other) return one < other ? -1 : 1;
  }
  return 0;
}

export function keyRange(keys: readonly OrderKey[]): { first: OrderKey; last: OrderKey } | null {
  const sorted = [...keys].sort(compareKeys);
  const [first, last] = [sorted[0], sorted.at(-1)];
  return first && last ? { first, last } : null;
}

export type Placement =
  | "above"
  | "visible"
  | "below"
  /** Left the window on its older side. */
  | "unloadedOlder"
  /** Newer than all that is loaded. */
  | "unloadedNewer"
  | "unknown";

/** `key` is from when the message was in the window, so that one that left it can still be placed. */
export function placementOf(now: {
  index: number | null;
  visible: { first: number; last: number } | null;
  key: OrderKey | null;
  loaded: { first: OrderKey; last: OrderKey } | null;
  hasMoreAfter: boolean;
}): Placement {
  const { index, visible, key, loaded } = now;
  if (index !== null) {
    if (!visible) return "unknown";
    if (index < visible.first) return "above";
    return index > visible.last ? "below" : "visible";
  }
  if (!key || !loaded) return "unknown";
  if (compareKeys(key, loaded.first) < 0) return "unloadedOlder";
  return compareKeys(key, loaded.last) > 0 && now.hasMoreAfter ? "unloadedNewer" : "unknown";
}

export const isPassed = (placement: Placement) => placement === "above" || placement === "unloadedOlder";
export const isAhead = (placement: Placement) => placement === "below" || placement === "unloadedNewer";
export const isOnScreenOrAhead = (placement: Placement) => placement === "visible" || isAhead(placement);

export interface Stop {
  messageIdHex: string;
  placement: Placement;
}

export type Destination =
  | { type: "replyOrigin"; messageIdHex: string }
  | { type: "firstUnread"; messageIdHex: string }
  | { type: "latest" };

export function destinationOf(replyOrigin: Stop | null, firstUnread: Stop | null): Destination {
  if (replyOrigin && isAhead(replyOrigin.placement)) {
    return { type: "replyOrigin", messageIdHex: replyOrigin.messageIdHex };
  }
  if (firstUnread && isAhead(firstUnread.placement)) {
    return { type: "firstUnread", messageIdHex: firstUnread.messageIdHex };
  }
  return { type: "latest" };
}

/**
 * A stop is passed by going beyond it after it was on the screen or ahead. A first unread message that was never loaded
 * cannot be placed, so it stays a stop until the reader reaches it.
 */
export const hasPassed = (placement: Placement, wasOnScreenOrAhead: boolean) => wasOnScreenOrAhead && isPassed(placement);
