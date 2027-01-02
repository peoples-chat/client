// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationReactionPolicy.swift and
// MessageBubble.swift (ReactionPillPresentation)
// What a press on a reaction does, as the core has it (core/crates/domain/src/conversation/mutations/press.rs).
import { singleEmoji } from "../../features/conversation/messages/rules";
import { reactionEmoji } from "../../features/conversation/messages/sanitize";
import type { ConversationReaction, ConversationReactions, ReactionPress } from "../backend";

/** A reaction before the press is known. */
export type Reaction = Omit<ConversationReaction, "press">;

function pressOf(item: Reaction, items: readonly Reaction[], omittedKinds: number): ReactionPress {
  if (item.viewerReacted) {
    const alone = omittedKinds === 0 && items.every((other) => !other.viewerReacted || other.emoji === item.emoji);
    return alone ? "removeAll" : "details";
  }
  return singleEmoji(item.emoji) === item.emoji && reactionEmoji(item.emoji) === item.emoji ? "add" : "details";
}

/** The reactions, each with what a press on it does. */
export function pressed({ items, ...rest }: Omit<ConversationReactions, "items"> & { items: readonly Reaction[] }): ConversationReactions {
  return { ...rest, items: items.map((item) => ({ ...item, press: pressOf(item, items, rest.omittedKinds) })) };
}
