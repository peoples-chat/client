// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageReactionsModel.swift (ReactionDetailsPresentation),
// ConversationReactionPolicy.swift, ConversationViewModel.swift (ReactionDetails) and MessageBubble.swift
// (ReactionPillPresentation, by whitenoise-iosTests/MessageClusterAndReactionLayoutTests.swift)
// What a press on a reaction does, and who reacted with what, from the core's groups.
import type { ConversationReactions, EmojiGroup, ReactionDetails } from "../../../backend/backend";
import { singleEmoji } from "../messages/rules";
import { reactionEmoji } from "../messages/sanitize";

export const ownEmojis = ({ items }: ConversationReactions) =>
  items.filter(({ viewerReacted }) => viewerReacted).map(({ emoji }) => emoji);

/** Taking a reaction back takes all own ones of the message back. */
export function canRemoveAlone(emoji: string, reactions: ConversationReactions): boolean {
  return reactions.omittedKinds === 0 && ownEmojis(reactions).every((own) => own === emoji);
}

/** What a press on a reaction under a bubble does. */
export function pressOf(emoji: string, reactions: ConversationReactions): "toggle" | "showDetails" {
  const item = reactions.items.find((one) => one.emoji === emoji);
  if (!item) return "showDetails";
  if (item.viewerReacted) return canRemoveAlone(emoji, reactions) ? "toggle" : "showDetails";
  return singleEmoji(emoji) === emoji && reactionEmoji(emoji) === emoji ? "toggle" : "showDetails";
}

// Everybody who reacted

export interface Reactor {
  sender: string;
  emojis: string[];
}

/** Those of one emoji, or of all. The own account first, the others by name. */
export function reactorsOf(groups: readonly EmojiGroup[], emoji: string | null, own: string, nameOf: (id: string) => string): Reactor[] {
  const emojis = new Map<string, string[]>();
  for (const group of groups) {
    if (emoji !== null && group.emoji !== emoji) continue;
    for (const sender of group.senders) emojis.set(sender, [...(emojis.get(sender) ?? []), group.emoji]);
  }
  return [...emojis]
    .map(([sender, reacted]) => ({ sender, emojis: reacted }))
    .sort((a, b) => {
      if ((a.sender === own) !== (b.sender === own)) return a.sender === own ? -1 : 1;
      const names = nameOf(a.sender).localeCompare(nameOf(b.sender), undefined, { sensitivity: "base" });
      return names || (a.sender < b.sender ? -1 : 1);
    });
}

/** The chosen emoji stays while the list is not known, and goes when the list has it no more. */
export const keptFilter = (chosen: string | null, content: ReactionDetails) =>
  chosen === null || content.type !== "details" || content.groups.some(({ emoji }) => emoji === chosen) ? chosen : null;
