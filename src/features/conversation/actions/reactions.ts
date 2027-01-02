// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageReactionsModel.swift (ReactionDetailsPresentation)
// and ConversationViewModel.swift (ReactionDetails)
// Who reacted with what, from the core's groups. What a press on a reaction does is the core's (`press`,
// core/crates/domain/src/conversation/mutations/press.rs).
import type { ConversationReactions, EmojiGroup, ReactionDetails } from "../../../backend/backend";

/** What the account reacted with, for the menu's row of emoji. */
export const ownEmojis = ({ items }: ConversationReactions) =>
  items.filter(({ viewerReacted }) => viewerReacted).map(({ emoji }) => emoji);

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
