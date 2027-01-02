// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/QuickReactionChoices.swift and Core/AppState.swift
// (defaultReactions, addRecentReaction)
// The six reactions that are one press away: the user's own, or the latest and then the usual ones. Kept on this device.
import { deviceStorage } from "../../../app/deviceStorage";
import { reactionEmoji } from "../messages/sanitize";

export const quickLimit = 6;
/** The design's six (m-message-actions), as Brian decided on 2026-12-02 (#988); White Noise has ❤️ 🤘 🔥 😂 🦫 🚀. */
export const defaultReactions = ["❤️", "👍", "😂", "😮", "😢", "🙏"];
/** The user's own six. The emoji picker (#239) is where they are chosen. */
export const quickKey = "reactions.quick";
export const recentKey = "reactions.recent";

type Storage = Pick<ReturnType<typeof deviceStorage>, "getItem" | "setItem">;

/** Variation selectors make no other emoji. */
const identity = (emoji: string) => emoji.replace(/[︎️]/g, "");

export function normalized(choices: readonly string[]): string[] {
  const seen = new Set<string>();
  return [...choices, ...defaultReactions]
    .map(reactionEmoji)
    .filter((emoji) => {
      if (emoji === "" || seen.has(identity(emoji))) return false;
      seen.add(identity(emoji));
      return true;
    })
    .slice(0, quickLimit);
}

function list(storage: Storage, key: string): string[] | null {
  try {
    const stored: unknown = JSON.parse(storage.getItem(key) ?? "null");
    return Array.isArray(stored) ? stored.filter((item) => typeof item === "string") : null;
  } catch {
    return null;
  }
}

export const quickReactions = (storage: Storage = deviceStorage()): string[] =>
  normalized(list(storage, quickKey) ?? list(storage, recentKey) ?? []);

export function addRecentReaction(emoji: string, storage: Storage = deviceStorage()) {
  const others = (list(storage, recentKey) ?? []).filter((other) => identity(other) !== identity(emoji));
  storage.setItem(recentKey, JSON.stringify([emoji, ...others].slice(0, quickLimit)));
}
