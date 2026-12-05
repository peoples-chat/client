// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageReactionsModel.swift (ReactionDetailsPresentation),
// ConversationReactionPolicy.swift, ConversationViewModel.swift (ReactionDetails) and MessageBubble.swift
// (ReactionPillPresentation, by whitenoise-iosTests/MessageClusterAndReactionLayoutTests.swift)
// Reactions as they show before MDK answers, and everybody who reacted.
import type { ConversationReactions, TimelineUserReaction } from "../../../backend/backend";
import { singleEmoji } from "../messages/rules";
import { reactionEmoji } from "../messages/sanitize";

/** What the user asked for and MDK's rows do not show yet, for one message. */
export interface ReactionChange {
  added: ReadonlySet<string>;
  removed: ReadonlySet<string>;
}

export const noChange: ReactionChange = { added: new Set(), removed: new Set() };
export const isEmptyChange = ({ added, removed }: ReactionChange) => added.size === 0 && removed.size === 0;

export const ownEmojis = ({ items }: ConversationReactions) =>
  items.filter(({ viewerReacted }) => viewerReacted).map(({ emoji }) => emoji);

export function withChange(reactions: ConversationReactions, change: ReactionChange | undefined, own: string): ConversationReactions {
  if (!change || isEmptyChange(change)) return reactions;
  const items = reactions.items.flatMap((item) => {
    if (change.removed.has(item.emoji) && item.viewerReacted) {
      const left = { ...item, count: item.count - 1, viewerReacted: false, reactors: item.reactors.filter((id) => id !== own) };
      return left.count > 0 ? [left] : [];
    }
    if (change.added.has(item.emoji) && !item.viewerReacted) {
      return [{ ...item, count: item.count + 1, viewerReacted: true, reactors: [...item.reactors, own] }];
    }
    return [item];
  });
  for (const emoji of change.added) {
    if (items.some((item) => item.emoji === emoji)) continue;
    items.push({ emoji, count: 1, reactors: [own], viewerReacted: true, reactionMessageIdHex: null });
  }
  const sum = (all: ConversationReactions["items"]) => all.reduce((count, item) => count + item.count, 0);
  return {
    items,
    totalCount: reactions.totalCount - sum(reactions.items) + sum(items),
    totalKinds: items.length + reactions.omittedKinds,
    omittedKinds: reactions.omittedKinds,
  };
}

/** Without what MDK's row shows by now: kept, it would change a later reaction. */
export function unconfirmed(change: ReactionChange, reactions: ConversationReactions): ReactionChange {
  const own = new Set(ownEmojis(reactions));
  return {
    added: new Set([...change.added].filter((emoji) => !own.has(emoji))),
    removed: new Set([...change.removed].filter((emoji) => own.has(emoji))),
  };
}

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

export interface EmojiGroup {
  emoji: string;
  senders: string[];
  count: number;
}

export interface Reactor {
  sender: string;
  emojis: string[];
}

export interface ReactionsRead {
  phase: "loading" | "loaded" | "failed";
  /** The last complete read. Null: none yet. */
  reactions: readonly TimelineUserReaction[] | null;
  error: unknown;
}

export type DetailsContent =
  | { type: "loading" }
  | { type: "failed"; error: unknown }
  | { type: "empty" }
  | { type: "details"; groups: EmojiGroup[]; refreshFailed: boolean };

/**
 * What the sheet shows. `projected` is the row's reactions, with those on their way; null when the message is not in the
 * window. Until the first read it shows by itself if it names everybody.
 */
export function detailsContent(read: ReactionsRead, projected: ConversationReactions | null, own: string): DetailsContent {
  const failed = read.phase === "failed";
  if (read.reactions === null) {
    if (failed) return { type: "failed", error: read.error };
    const groups = projected ? completeGroups(projected) : null;
    return groups && groups.length > 0 ? { type: "details", groups, refreshFailed: false } : { type: "loading" };
  }
  const groups = emojiGroups(read.reactions, projected, own);
  if (groups.length > 0) return { type: "details", groups, refreshFailed: failed };
  return failed ? { type: "failed", error: read.error } : { type: "empty" };
}

function completeGroups({ items, omittedKinds }: ConversationReactions): EmojiGroup[] | null {
  if (omittedKinds > 0 || items.some(({ count, reactors }) => count > reactors.length)) return null;
  return items.map(({ emoji, reactors, count }) => ({ emoji, senders: reactors, count }));
}

/**
 * The read by emoji. The own reactions are those of the row, which has what is on its way. When the row has every kind, one
 * it has no more is left out: the read may be older.
 */
function emojiGroups(reactions: readonly TimelineUserReaction[], projected: ConversationReactions | null, own: string): EmojiGroup[] {
  const others = new Map<string, Set<string>>();
  const mineInRead = new Set<string>();
  for (const { emoji, sender } of reactions) {
    if (emoji === "" || sender === "") continue;
    if (sender === own) mineInRead.add(emoji);
    else others.set(emoji, (others.get(emoji) ?? new Set()).add(sender));
  }
  const items = new Map((projected?.items ?? []).map((item) => [item.emoji, item]));
  const hasEveryKind = projected?.omittedKinds === 0;
  const all = new Set([...others.keys(), ...mineInRead, ...(projected ? ownEmojis(projected) : [])]);
  const groups = [...all].flatMap((emoji): EmojiGroup[] => {
    const item = items.get(emoji);
    if (hasEveryKind && !item) return [];
    const mine = item ? item.viewerReacted : mineInRead.has(emoji);
    const senders = [...(others.get(emoji) ?? []), ...(mine && own !== "" ? [own] : [])];
    return senders.length > 0 ? [{ emoji, senders, count: senders.length }] : [];
  });
  return groups.sort((a, b) => b.count - a.count || (a.emoji < b.emoji ? -1 : 1));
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
export const keptFilter = (chosen: string | null, content: DetailsContent) =>
  chosen === null || content.type !== "details" || content.groups.some(({ emoji }) => emoji === chosen) ? chosen : null;
