// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise, in whitenoise-ios/whitenoise-ios/Conversation/: Stickers.swift (StickerBubbleLayout,
// StickerLoadPolicy, StickerPackPresentation), EmojiSets.swift (EmojiSetPresentation), EmojiPicker.swift (EmojiRecents) and
// QuickReactionChoices.swift (replacing)
// What stickers, sticker packs and emoji sets show, and when, without the screen.
import type {
  EmojiSet,
  EmojiSetInstallProgress,
  StickerPack,
  TimelineMessageRecord,
  UserEmojiList,
} from "../../backend/backend";
import { deviceStorage } from "../../app/session";
import type { Translate } from "../../i18n";
import { defaultReactions, normalized } from "../conversation/actions/quickReactions";
import { publicKeyOf } from "../conversation/messages/bech32";
import { messageBody, reactionEmoji } from "../conversation/messages/sanitize";

type Storage = Pick<ReturnType<typeof deviceStorage>, "getItem" | "setItem">;

// Recently used emoji

export const recentsKey = "chat.emoji-picker.recents";
export const recentsLimit = 40;

/** Before anything was picked, the usual reactions. */
export function recentEmoji(storage: Storage = deviceStorage()): string[] {
  try {
    const stored: unknown = JSON.parse(storage.getItem(recentsKey) ?? "null");
    if (Array.isArray(stored)) return stored.filter((item): item is string => typeof item === "string");
  } catch {
    // What cannot be read is as if nothing was picked.
  }
  return [...defaultReactions];
}

export function recordRecentEmoji(emoji: string, storage: Storage = deviceStorage()) {
  const list = [emoji, ...recentEmoji(storage).filter((other) => other !== emoji)].slice(0, recentsLimit);
  storage.setItem(recentsKey, JSON.stringify(list));
}

// Quick reactions

/** Variation selectors make no other emoji. */
const identity = (emoji: string) => emoji.replace(/[︎️]/g, "");

/** One slot replaced. An emoji that is in another slot already changes places with this one, so there are always six. */
export function replacingQuick(choices: readonly string[], index: number, raw: string): string[] {
  const result = normalized(choices);
  if (index < 0 || index >= result.length) return result;
  const choice = reactionEmoji(raw);
  if (choice === "") return result;
  const existing = result.findIndex((emoji) => identity(emoji) === identity(choice));
  if (existing === -1) result[index] = choice;
  else if (existing !== index) [result[existing], result[index]] = [result[index] ?? choice, result[existing] ?? choice];
  return result;
}

// Text from others

/** Trimmed, cleaned and at most `max` characters; null when nothing is left. */
function peerText(raw: string | null | undefined, max: number): string | null {
  const text = messageBody(raw ?? "").trim();
  return text === "" ? null : [...text].slice(0, max).join("");
}

// Stickers

/** A sticker is drawn without a bubble only when its message has nothing else: no text, quote or attachment. */
export const standsAlone = (row: Pick<TimelineMessageRecord, "plaintext" | "replyPreview" | "media">) =>
  row.replyPreview === null && row.media.length === 0 && row.plaintext.trim() === "";

/**
 * Whether a sticker in the timeline loads without a tap. Loading asks the pack author's server, so a received sticker loads
 * by itself only from a pack the user installed, and only while pictures are downloaded by themselves. Their own were
 * loaded to send them.
 */
export const loadsAutomatically = (mine: boolean, packInstalled: boolean, automaticImages: boolean) =>
  mine || (packInstalled && automaticImages);

const emojiPresentation = /\p{Emoji_Presentation}/u;

/** What stands for a sticker: its emoji when the pack names one, otherwise "Sticker". */
export function stickerLabel(emoji: string | null | undefined, t: Translate): string {
  const text = messageBody(emoji ?? "").trim();
  const short = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].length <= 4;
  if (text === "" || !short || !emojiPresentation.test(text)) return t("emoji.sticker");
  return t("emoji.sticker-with", { emoji: text });
}

/** The spoken description of a sticker. */
export function stickerDescription(alt: string | null | undefined, emoji: string | null | undefined, t: Translate): string {
  const text = peerText(alt, 120);
  return text === null ? stickerLabel(emoji, t) : t("emoji.sticker-alt", { alt: text });
}

/** A pasted link, coordinate or `naddr`; null when there is nothing to look up. The back end checks it. */
export function lookupInput(raw: string): string | null {
  const text = raw.trim();
  return text === "" || new TextEncoder().encode(text).length > 2048 ? null : text;
}

export const packTitle = (pack: Pick<StickerPack, "title">, t: Translate) => peerText(pack.title, 80) ?? t("emoji.sticker-pack");
export const packDescription = (pack: Pick<StickerPack, "description">) => peerText(pack.description, 500);
export const packSummary = (pack: Pick<StickerPack, "stickers">, t: Translate) =>
  t("emoji.sticker-count", { count: pack.stickers.length });

/** Packs to offer: not installed and with stickers, in the back end's order. */
export const discoverablePacks = (packs: readonly StickerPack[], installed: ReadonlySet<string>) =>
  packs.filter((pack) => !pack.installed && !installed.has(pack.coordinate) && pack.stickers.length > 0);

export type Discovery =
  | { type: "loading" }
  | { type: "found" }
  /** The relays answered and have none. */
  | { type: "none" }
  | { type: "noMatches" }
  /** The relays could not be reached and nothing is known. */
  | { type: "unreachable"; message: string };

/** What Discover shows. What is known stays when a refresh fails: a failure never reads as "there are none". */
export function discovery(loading: boolean, count: number, search: string, syncError: string | null): Discovery {
  if (count > 0) return { type: "found" };
  if (loading) return { type: "loading" };
  if (syncError !== null) return { type: "unreachable", message: syncError };
  return search.trim() === "" ? { type: "none" } : { type: "noMatches" };
}

// Emoji sets

export const setTitle = (set: Pick<EmojiSet, "title" | "identifier">, t: Translate) =>
  peerText(set.title, 80) ?? peerText(set.identifier, 80) ?? t("emoji.emoji-set");
export const setDescription = (set: Pick<EmojiSet, "description">) => peerText(set.description, 500);
export const setSummary = (set: Pick<EmojiSet, "emoji">, t: Translate) => t("emoji.emoji-count", { count: set.emoji.length });

/** How many emoji of a set cannot be used; zero when all can. */
export const skippedCount = (set: Pick<EmojiSet, "skipped" | "skippedCount">) => Math.max(set.skippedCount, set.skipped.length);

/** Sets to offer: not installed and with emoji. */
export const discoverableSets = (sets: readonly EmojiSet[], installed: ReadonlySet<string>) =>
  sets.filter((set) => set.installed === null && !installed.has(set.coordinate) && set.emoji.length > 0);

/** The sets the account's own list names that are not installed here, in its order. */
export function suggestedSets(list: UserEmojiList, installed: ReadonlySet<string>): EmojiSet[] {
  const seen = new Set<string>();
  return discoverableSets(list.sets, installed).filter(({ coordinate }) => !seen.has(coordinate) && seen.add(coordinate));
}

export type SetAction = "install" | "update" | "remove";

/** `installed` is what the library knows now: the set's own state can be older. */
export function setAction(set: Pick<EmojiSet, "installed">, installed: boolean): SetAction {
  if (!installed) return "install";
  return set.installed?.updateAvailable ? "update" : "remove";
}

/** How far an install is; null while the back end has not counted the set. */
export const fraction = ({ completedEmoji, totalEmoji }: EmojiSetInstallProgress) =>
  totalEmoji > 0 ? Math.min(1, completedEmoji / totalEmoji) : null;

/** Only a whole `npub` or hex key names an author whose sets are fetched, so that typing one does not fetch at each key. */
export function namesAuthor(search: string): boolean {
  const text = search.trim().toLowerCase();
  if (text.startsWith("npub1")) return text.length <= 100 && publicKeyOf(text) !== null;
  return /^[0-9a-f]{64}$/.test(text);
}

/** The hosts a set's pictures come from, to say before anything is loaded. */
export function hostsOf(set: Pick<EmojiSet, "emoji" | "imageUrl">): string[] {
  const hosts = new Set<string>();
  for (const url of [set.imageUrl, ...set.emoji.map((entry) => entry.url)]) {
    if (!url) continue;
    try {
      hosts.add(new URL(url).host);
    } catch {
      // Not an address: nothing is loaded from it.
    }
  }
  return [...hosts].sort();
}
