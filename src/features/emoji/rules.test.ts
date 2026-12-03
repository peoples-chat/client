// SPDX-License-Identifier: AGPL-3.0-only
// The rules of the picker, stickers, packs, sets and custom emoji, after White Noise's EmojiPicker.swift, Stickers.swift,
// EmojiSets.swift, CustomEmoji.swift and QuickReactionChoices.swift.
import { describe, expect, it } from "vitest";
import type { EmojiSet, MediaAttachmentOutcome, StickerPack } from "../../backend/backend";
import { t } from "../../i18n";
import { defaultReactions } from "../conversation/actions/quickReactions";
import { accepted, fakeReference } from "../media/fixtures";
import { categories, indexed, loadCatalog, searchCatalog, searchLimit } from "./catalog";
import { emojiTag, emojiTags, emojiTokens, resolveEmoji } from "./customEmoji";
import {
  discoverablePacks,
  discoverableSets,
  discovery,
  fraction,
  hostsOf,
  loadsAutomatically,
  lookupInput,
  namesAuthor,
  packDescription,
  packSummary,
  packTitle,
  recentEmoji,
  recentsKey,
  recentsLimit,
  recordRecentEmoji,
  replacingQuick,
  setAction,
  setSummary,
  setTitle,
  skippedCount,
  standsAlone,
  stickerDescription,
  stickerLabel,
  suggestedSets,
} from "./rules";

const memory = () => {
  const items = new Map<string, string>();
  return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) };
};

describe("the catalog", () => {
  const entries = indexed([
    { e: "😺", n: "grinning cat", g: 0, k: ["cat", "face"] },
    { e: "🐱", n: "cat face", g: 2, k: ["cat", "pet"] },
    { e: "🐈", n: "cat", g: 2, k: ["pet"] },
    { e: "🚀", n: "rocket", g: 4, k: ["space"] },
    { e: "🌵", n: "cactus", g: 2, k: ["plant"] },
  ]);

  it("ranks the whole name, then its start, a part, a keyword, the start of a keyword", () => {
    expect(searchCatalog(entries, "cat").map(({ emoji }) => emoji)).toEqual(["🐈", "🐱", "😺"]);
    expect(searchCatalog(entries, "ca").map(({ emoji }) => emoji)).toEqual(["🌵", "🐈", "🐱", "😺"]);
    expect(searchCatalog(entries, "spa").map(({ emoji }) => emoji)).toEqual(["🚀"]);
    expect(searchCatalog(entries, "pet").map(({ emoji }) => emoji)).toEqual(["🐈", "🐱"]);
  });

  it("needs every word, ignores case, and gives all for nothing", () => {
    expect(searchCatalog(entries, "CAT  Pet").map(({ emoji }) => emoji)).toEqual(["🐈", "🐱"]);
    expect(searchCatalog(entries, "cat rocket")).toEqual([]);
    expect(searchCatalog(entries, "   ")).toBe(entries);
  });

  it("gives at most 120", async () => {
    const all = await loadCatalog();
    expect(all.length).toBeGreaterThan(1500);
    expect(searchCatalog(all, "a")).toHaveLength(searchLimit);
    expect(new Set(all.map(({ group }) => group))).toEqual(new Set(categories.map(({ id }) => id)));
    expect(all[0]).toMatchObject({ emoji: "😀", name: "grinning face", group: 0 });
  });
});

describe("recently used", () => {
  it("starts with the usual reactions, puts the last first, once, and keeps 40", () => {
    const storage = memory();
    expect(recentEmoji(storage)).toEqual(defaultReactions);
    recordRecentEmoji("😀", storage);
    recordRecentEmoji("🔥", storage);
    expect(recentEmoji(storage).slice(0, 3)).toEqual(["🔥", "😀", "❤️"]);
    expect(recentEmoji(storage).filter((emoji) => emoji === "🔥")).toHaveLength(1);
    for (let index = 0; index < 50; index += 1) recordRecentEmoji(String.fromCodePoint(0x1f400 + index), storage);
    expect(recentEmoji(storage)).toHaveLength(recentsLimit);
    storage.setItem(recentsKey, "{");
    expect(recentEmoji(storage)).toEqual(defaultReactions);
  });
});

describe("quick reactions", () => {
  it("replaces a slot, or swaps with the one that has the emoji already", () => {
    expect(replacingQuick(defaultReactions, 0, "😀")).toEqual(["😀", ...defaultReactions.slice(1)]);
    expect(replacingQuick(defaultReactions, 0, "🙏")).toEqual(["🙏", "👍", "😂", "😮", "😢", "❤️"]);
    expect(replacingQuick(defaultReactions, 1, "❤")).toEqual(["👍", "❤️", "😂", "😮", "😢", "🙏"]);
    expect(replacingQuick(defaultReactions, 9, "😀")).toEqual(defaultReactions);
    expect(replacingQuick(defaultReactions, 0, "  ")).toEqual(defaultReactions);
  });
});

describe("stickers", () => {
  it("stand without a bubble only alone", () => {
    expect(standsAlone({ plaintext: " \n", replyPreview: null, media: [] })).toBe(true);
    expect(standsAlone({ plaintext: "caption", replyPreview: null, media: [] })).toBe(false);
    expect(standsAlone({ plaintext: "", replyPreview: null, media: [accepted(fakeReference("a.png", "image/png"))] })).toBe(false);
  });

  it("load by themselves when they are the user's own, or of an installed pack while pictures download", () => {
    expect(loadsAutomatically(true, false, false)).toBe(true);
    expect(loadsAutomatically(false, true, true)).toBe(true);
    expect(loadsAutomatically(false, true, false)).toBe(false);
    expect(loadsAutomatically(false, false, true)).toBe(false);
  });

  it("are named by their emoji or alt text, cleaned and short", () => {
    expect(stickerLabel("😺", t)).toBe("😺 Sticker");
    expect(stickerLabel(" 👍🏽 ", t)).toBe("👍🏽 Sticker");
    expect(stickerLabel("cat", t)).toBe("Sticker");
    expect(stickerLabel("😺😺😺😺😺", t)).toBe("Sticker");
    expect(stickerLabel(null, t)).toBe("Sticker");
    expect(stickerDescription("A cat‮ waving", "😺", t)).toBe("Sticker: A cat waving");
    expect(stickerDescription("x".repeat(200), null, t)).toBe(`Sticker: ${"x".repeat(120)}`);
    expect(stickerDescription("  ", "😺", t)).toBe("😺 Sticker");
  });
});

const pack = (more: Partial<StickerPack>): StickerPack => ({
  coordinate: "30031:a:b",
  authorPubkeyHex: "a",
  identifier: "b",
  eventIdHex: "e",
  createdAt: 0,
  title: "Cats",
  description: null,
  cover: null,
  stickers: [],
  license: null,
  installed: false,
  ...more,
});

describe("sticker packs", () => {
  const sticker = { packCoordinate: "", shortcode: "a", url: "", plaintextSha256: "", mime: "image/png", width: null, height: null, alt: null, emoji: null };

  it("have a title, description and count that are cleaned and short", () => {
    expect(packTitle(pack({ title: "  " }), t)).toBe("Sticker Pack");
    expect(packTitle(pack({ title: "y".repeat(100) }), t)).toHaveLength(80);
    expect(packDescription(pack({ description: " " }))).toBeNull();
    expect(packDescription(pack({ description: "z".repeat(600) }))).toHaveLength(500);
    expect(packSummary(pack({ stickers: [sticker] }), t)).toBe("1 sticker");
    expect(packSummary(pack({ stickers: [sticker, sticker] }), t)).toBe("2 stickers");
  });

  it("to discover are not installed and have stickers", () => {
    const empty = pack({ coordinate: "1" });
    const installed = pack({ coordinate: "2", stickers: [sticker], installed: true });
    const known = pack({ coordinate: "3", stickers: [sticker] });
    const fresh = pack({ coordinate: "4", stickers: [sticker] });
    expect(discoverablePacks([empty, installed, known, fresh], new Set(["3"]))).toEqual([fresh]);
  });

  it("are looked up by what was pasted, trimmed and at most 2 KiB", () => {
    expect(lookupInput("  naddr1x ")).toBe("naddr1x");
    expect(lookupInput("   ")).toBeNull();
    expect(lookupInput("a".repeat(2049))).toBeNull();
  });

  it("Discover never says there are none when the relays could not be asked", () => {
    expect(discovery(true, 2, "", "down")).toEqual({ type: "found" });
    expect(discovery(true, 0, "", null)).toEqual({ type: "loading" });
    expect(discovery(false, 0, "", "down")).toEqual({ type: "unreachable", message: "down" });
    expect(discovery(false, 0, " ", null)).toEqual({ type: "none" });
    expect(discovery(false, 0, "cats", null)).toEqual({ type: "noMatches" });
  });
});

const set = (more: Partial<EmojiSet>): EmojiSet => ({
  coordinate: "30030:a:b",
  kind: 30030,
  authorPubkeyHex: "a",
  identifier: "blobs",
  eventIdHex: "e",
  createdAt: 0,
  title: null,
  description: null,
  imageUrl: null,
  emoji: [],
  skipped: [],
  skippedCount: 0,
  installed: null,
  ...more,
});

describe("emoji sets", () => {
  const installedState = { eventIdHex: "e", createdAt: 0, installedAt: 0, emojiCount: 1, byteLen: 1, updateAvailable: false };

  it("are titled by their title, else their name, else Emoji Set", () => {
    expect(setTitle(set({ title: "Blob party" }), t)).toBe("Blob party");
    expect(setTitle(set({}), t)).toBe("blobs");
    expect(setTitle(set({ identifier: "" }), t)).toBe("Emoji Set");
    expect(setSummary(set({ emoji: [{ shortcode: "a", url: "" }] }), t)).toBe("1 emoji");
  });

  it("count what was skipped, also beyond those listed", () => {
    expect(skippedCount(set({}))).toBe(0);
    expect(skippedCount(set({ skippedCount: 70, skipped: [] }))).toBe(70);
  });

  it("offer install, update or remove", () => {
    expect(setAction(set({}), false)).toBe("install");
    expect(setAction(set({ installed: installedState }), false)).toBe("install");
    expect(setAction(set({ installed: installedState }), true)).toBe("remove");
    expect(setAction(set({ installed: { ...installedState, updateAvailable: true } }), true)).toBe("update");
  });

  it("say how far an install is once it is counted", () => {
    expect(fraction({ completedEmoji: 0, totalEmoji: 0, transferredBytes: 0 })).toBeNull();
    expect(fraction({ completedEmoji: 1, totalEmoji: 4, transferredBytes: 0 })).toBe(0.25);
    expect(fraction({ completedEmoji: 5, totalEmoji: 4, transferredBytes: 0 })).toBe(1);
  });

  it("are fetched by author only for a whole key", () => {
    expect(namesAuthor("npub1qqq")).toBe(false);
    expect(namesAuthor("npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6")).toBe(true);
    expect(namesAuthor("a".repeat(64))).toBe(true);
    expect(namesAuthor("blobs")).toBe(false);
  });

  it("to discover or suggest are not installed, have emoji, and come once", () => {
    const one = set({ coordinate: "1", emoji: [{ shortcode: "a", url: "" }] });
    const empty = set({ coordinate: "2" });
    const installed = set({ coordinate: "3", emoji: [{ shortcode: "a", url: "" }], installed: installedState });
    expect(discoverableSets([one, empty, installed], new Set())).toEqual([one]);
    const list = { eventIdHex: null, createdAt: null, ownEmoji: null, sets: [one, one, installed], missingSetCoordinates: [], complete: true };
    expect(suggestedSets(list, new Set())).toEqual([one]);
    expect(suggestedSets(list, new Set(["1"]))).toEqual([]);
  });

  it("name the hosts their pictures come from", () => {
    const named = set({
      imageUrl: "https://covers.example/a.png",
      emoji: [
        { shortcode: "a", url: "https://emoji.example/a.png" },
        { shortcode: "b", url: "https://emoji.example/b.png" },
        { shortcode: "c", url: "not an address" },
      ],
    });
    expect(hostsOf(named)).toEqual(["covers.example", "emoji.example"]);
  });
});

describe("custom emoji", () => {
  const tag = (...values: string[]) => ({ values });

  it("are tags of a shortcode and an address, and the first one for a shortcode counts", () => {
    expect(emojiTag(tag("emoji", "party", "https://x/1"))).toEqual({ shortcode: "party", url: "https://x/1" });
    expect(emojiTag(tag("emoji", "party", "https://x/1", "30030:a:b"))).not.toBeNull();
    expect(emojiTag(tag("emoji", "par ty", "https://x/1"))).toBeNull();
    expect(emojiTag(tag("emoji", "x".repeat(65), "https://x/1"))).toBeNull();
    expect(emojiTag(tag("emoji", "party", " https://x/1"))).toBeNull();
    expect(emojiTag(tag("emoji", "party", ""))).toBeNull();
    expect(emojiTag(tag("e", "party", "https://x/1"))).toBeNull();
    expect(emojiTags([tag("emoji", "a", "1"), tag("emoji", "a", "2"), tag("emoji", "b", "3")])).toEqual([
      { shortcode: "a", url: "1" },
      { shortcode: "b", url: "3" },
    ]);
  });

  it("are drawn from the message's own picture whose locator is the tag's address", () => {
    const picture = fakeReference("party.png", "image/png");
    const file = fakeReference("notes.txt", "text/plain");
    const media: MediaAttachmentOutcome[] = [accepted(file, 0), accepted(picture, 1)];
    const urlOf = (reference: typeof picture) => reference.locators[0]?.value ?? "";
    const tags = [tag("emoji", "party", urlOf(picture)), tag("emoji", "notes", urlOf(file)), tag("emoji", "gone", "https://x")];
    expect([...resolveEmoji(tags, media)]).toEqual([["party", 1]]);
    expect(resolveEmoji(tags, []).size).toBe(0);
    // The first tag counts even when it names nothing.
    expect(resolveEmoji([tag("emoji", "party", "https://x"), tag("emoji", "party", urlOf(picture))], media).size).toBe(0);
  });

  it("are found from left to right, and one that cannot be shown leaves its colon", () => {
    const known = new Set(["a", "b"]);
    expect(emojiTokens("x :a: y", known)).toEqual([
      { type: "text", text: "x " },
      { type: "emoji", shortcode: "a" },
      { type: "text", text: " y" },
    ]);
    expect(emojiTokens(":c:b:", known)).toEqual([
      { type: "text", text: ":c" },
      { type: "emoji", shortcode: "b" },
    ]);
    expect(emojiTokens("::a::", known)).toEqual([
      { type: "text", text: ":" },
      { type: "emoji", shortcode: "a" },
      { type: "text", text: ":" },
    ]);
    expect(emojiTokens("no :a: here", new Set())).toEqual([{ type: "text", text: "no :a: here" }]);
    expect(emojiTokens("", known)).toEqual([]);
  });
});
