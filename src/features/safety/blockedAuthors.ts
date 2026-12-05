// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/TimelineStore.swift (setBlockedAuthorIds,
// isBlockedAuthor, visibleTimelineItem, and the reply preview of a blocked author) and ConversationViewModel.swift
// (applyBlockedAuthors)
// What a conversation shows of the people the account blocked: nothing they wrote, in a group as in a chat of two.
import type { ConversationState } from "../../backend/conversation";
import { pendingIdOf } from "../conversation/composer/optimistic";

/**
 * The window without the rows of blocked people, and without the quote of an answer to one of them: the answer stays, and
 * says nothing in the quote's place. A row that did not change is the same object. `blocked` is in lower case.
 */
export function withoutBlockedAuthors(window: ConversationState, blocked: ReadonlySet<string>): ConversationState {
  if (blocked.size === 0) return window;
  const isBlocked = (sender: string) => blocked.has(sender.toLowerCase());
  let changed = false;
  const messages = window.messages.flatMap((message) => {
    const { timeline } = message;
    // What is on its way is the account's own, and no stored row yet.
    if (pendingIdOf(timeline.messageIdHex) === null && isBlocked(timeline.sender)) {
      changed = true;
      return [];
    }
    if (timeline.replyPreview && isBlocked(timeline.replyPreview.sender)) {
      changed = true;
      return [{ ...message, timeline: { ...timeline, replyToMessageIdHex: null, replyPreview: null } }];
    }
    return [message];
  });
  return changed ? { ...window, messages } : window;
}
