// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (TimelineBottom,
// TimelineUnreadDivider, TimelineInitialScroll) and TimelineTailMeasurement.swift
// Whether the reader is at the end of the conversation.

/** This close to the end is at the end. */
export const pinnedThreshold = 44;

export function isConversationTail(now: { distanceToBottom: number; hasMoreAfter: boolean; isPaging: boolean }): boolean {
  return !now.hasMoreAfter && !now.isPaging && now.distanceToBottom <= pinnedThreshold;
}

export function movedAwayState(now: {
  previous: boolean;
  isTail: boolean;
  isUserScrolling: boolean;
  hasMoreAfter: boolean;
}): boolean {
  if (now.isTail && !now.hasMoreAfter) return false;
  return now.isUserScrolling || now.previous;
}

/** Messages that are not loaded call for the button only while the reader is not at the end. */
export function showsScrollDown(now: { movedAway: boolean; hasMoreAfter: boolean; isAtBottom: boolean }): boolean {
  return now.movedAway || (now.hasMoreAfter && !now.isAtBottom);
}

/**
 * The divider says where to go on reading, so a first unread message that is on the screen anyway needs none, unless the
 * conversation was opened at it.
 */
export function suppressesUnreadDivider(now: {
  firstUnread: string | null;
  visible: readonly string[];
  openedAtUnread: boolean;
}): boolean {
  return !now.openedAtUnread && now.firstUnread !== null && now.visible.includes(now.firstUnread);
}
