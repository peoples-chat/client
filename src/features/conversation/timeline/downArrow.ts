// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/TimelineDownArrowStops.swift
// The down arrow goes to the end in steps: the message whose quote was tapped, the first unread one, the latest.
/** A message's place in MDK's order, as the core sends it (`ConversationMessage.orderKey`): compared, never read. */
export type OrderKey = string;

const compareKeys = (a: OrderKey, b: OrderKey): number => (a < b ? -1 : a > b ? 1 : 0);

export function keyRange(keys: readonly OrderKey[]): { first: OrderKey; last: OrderKey } | null {
  const sorted = [...keys].sort(compareKeys);
  const [first, last] = [sorted[0], sorted.at(-1)];
  return first !== undefined && last !== undefined ? { first, last } : null;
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
