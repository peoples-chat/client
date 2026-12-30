// SPDX-License-Identifier: AGPL-3.0-only
// Sticker packs and emoji sets over the fake, and what the real commands send. After the rules of MDK v0.19.0's
// crates/marmot-app/src/stickers.rs and emoji_sets.rs, and the library's of core/crates/domain/src/api/stickers.rs.
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, expectTypeOf, it } from "vitest";
import type {
  EmojiSet,
  EmojiSetAsset,
  Library,
  OpenCommandResult,
  StickerAsset,
  StickerPack,
  SubscriptionMessage,
} from "./backend";
import { createFakeBackend, fail, fakePeople } from "./fake";
import { createTauriBackend } from "./tauri";

const [alice, bob] = fakePeople;
if (!alice || !bob) throw new Error("the fake knows nobody");

afterEach(() => clearMocks());

const ana = "2".padStart(32, "0");
const left = "8".padStart(32, "0");
const runtimeError = { status: "error", error: { code: "Runtime" } };
const unknownVersion = "00".repeat(32);

async function data<Data>(answer: Promise<OpenCommandResult<Data>>): Promise<Data> {
  const result = await answer;
  if (result.status === "error") throw new Error(result.error.code);
  return result.data;
}

async function open() {
  const backend = createFakeBackend();
  const { commands } = backend;
  const { scopeId } = await data(commands.activateAccountScope(alice?.npub ?? ""));
  const packs = await data(commands.stickerPacks(scopeId, false, null, null));
  const sets = await data(commands.emojiSets(scopeId, false, null, null));
  const [cats, garden] = packs;
  const [blobs, letters] = sets;
  if (!cats || !garden || !blobs || !letters) throw new Error("the fake has none");
  return { backend, commands, scopeId, cats, garden, blobs, letters };
}

/** Follows the account's library: the latest is last. */
async function follow({ backend, commands, scopeId }: Awaited<ReturnType<typeof open>>) {
  const seen: Library[] = [];
  const channel = backend.channel((message: SubscriptionMessage<Library>) => {
    if (message.type !== "update") return;
    seen.push(message.data);
    void commands.ackSubscription(message.subId);
  });
  seen.push((await data(commands.openLibrary(scopeId, channel))).snapshot);
  return () => seen.at(-1) as Library;
}

const refOf = ({ coordinate, stickers: [sticker] }: StickerPack) => ({
  packCoordinate: coordinate,
  shortcode: sticker?.shortcode ?? "",
  plaintextSha256: sticker?.plaintextSha256 ?? "",
});

describe("a sticker pack", () => {
  it("is found, installed, by its link too, and removed", async () => {
    const { commands, scopeId, cats, garden } = await open();
    expect(await data(commands.stickerPacks(scopeId, true, null, null))).toEqual([cats]);
    expect(await data(commands.stickerPacks(scopeId, false, "GARDEN", null))).toEqual([garden]);
    expect(await data(commands.stickerPacks(scopeId, false, null, 1))).toEqual([cats]);
    const link = await data(commands.stickerPackShareLink(scopeId, garden.coordinate));
    expect(await data(commands.stickerPack(scopeId, link))).toEqual(garden);
    expect(await data(commands.fetchStickerPack(scopeId, garden.coordinate))).toEqual(garden);
    expect((await data(commands.installStickerPack(scopeId, link))).installed).toBe(true);
    expect(await data(commands.syncStickerPacks(scopeId, false))).toMatchObject({ installed: 2, pendingOperations: 0 });
    await data(commands.uninstallStickerPack(scopeId, garden.coordinate));
    expect(await data(commands.stickerPacks(scopeId, true, null, null))).toEqual([cats]);
  });

  it("is in the library while it is installed, and loads by itself while pictures download", async () => {
    const opened = await open();
    const { backend, commands, scopeId, cats, garden } = opened;
    const library = await follow(opened);
    expect(library()).toMatchObject({ packs: [cats], syncingPacks: false, installs: [], automaticPacks: [] });
    await data(commands.setMediaConnectivity(true));
    expect(library().automaticPacks).toEqual([cats.coordinate]);
    await data(commands.installStickerPack(scopeId, garden.coordinate));
    expect(library().packs?.map(({ coordinate }) => coordinate)).toEqual([cats.coordinate, garden.coordinate]);
    expect(library().automaticPacks).toEqual([cats.coordinate, garden.coordinate]);
    await data(commands.setMediaAutoDownload(scopeId, "image", "never"));
    expect(library().automaticPacks).toEqual([]);
    await data(commands.uninstallStickerPack(scopeId, garden.coordinate));
    expect(library().packs).toEqual([cats]);
    expect(backend.calls("openLibrary")).toHaveLength(1);
  });

  it("is read from the relays once a session, unless asked again", async () => {
    const { commands, scopeId } = await open();
    expect(await data(commands.syncStickerPacks(scopeId, false))).toMatchObject({ discovered: 2 });
    expect(await data(commands.syncStickerPacks(scopeId, false))).toBeNull();
    expect(await data(commands.syncStickerPacks(scopeId, true))).toMatchObject({ discovered: 2 });
  });

  it("that is unknown or not named is refused", async () => {
    const { commands, scopeId } = await open();
    const unknown = `30031:${"ab".repeat(32)}:none`;
    expect(await data(commands.stickerPack(scopeId, unknown))).toBeNull();
    expect(await commands.fetchStickerPack(scopeId, unknown)).toEqual(fail({ code: "StickerNotFound" }));
    expect(await commands.installStickerPack(scopeId, unknown)).toEqual(fail({ code: "StickerNotFound" }));
    for (const bad of ["", "nothing", "https://example.com/stickers?a=x"]) {
      expect(await commands.fetchStickerPack(scopeId, bad)).toMatchObject({ error: { code: "InvalidSticker" } });
      expect(await commands.stickerPackShareLink(scopeId, bad)).toMatchObject({ error: { code: "InvalidSticker" } });
    }
  });

  it("has stickers to show and send", async () => {
    const { backend, commands, scopeId, cats } = await open();
    const ref = refOf(cats);
    const asset = await data(commands.fetchStickerAsset(scopeId, ref));
    expect(asset).toEqual({ sticker: cats.stickers[0], pictureId: ref.plaintextSha256 });
    expect(backend.stickerUrl(scopeId, asset.pictureId)).toMatch(/^data:image/);
    const [target] = (await data(commands.timelineMessages(scopeId, { groupIdHex: ana }))).messages;
    const { messageIds } = await data(commands.sendSticker(scopeId, ana, ref, target?.messageIdHex ?? null));
    const page = await data(commands.timelineMessages(scopeId, { groupIdHex: ana, limit: 1 }));
    expect(page.messages).toMatchObject([
      { messageIdHex: messageIds[0], sticker: ref, plaintext: "", replyToMessageIdHex: target?.messageIdHex },
    ]);
    const other = { ...ref, plaintextSha256: "11".repeat(32) };
    expect(await commands.sendSticker(scopeId, ana, other, null)).toEqual(fail({ code: "StickerNotFound" }));
    expect(await commands.fetchStickerAsset(scopeId, other)).toEqual(fail({ code: "StickerNotFound" }));
    expect(await commands.sendSticker(scopeId, ana, ref, "zz")).toMatchObject({ error: { code: "InvalidHex" } });
    expect(await commands.sendSticker(scopeId, left, ref, null)).toEqual(fail({ code: "GroupRemoved", groupIdHex: left }));
  });
});

describe("an emoji set", () => {
  it("is found, looked at, installed and removed", async () => {
    const opened = await open();
    const { commands, scopeId, blobs } = opened;
    const library = await follow(opened);
    expect(await data(commands.emojiSets(scopeId, true, null, null))).toEqual([]);
    expect(await data(commands.emojiSets(scopeId, false, "blob_cat", null))).toEqual([blobs]);
    expect(await data(commands.emojiSet(scopeId, blobs.coordinate))).toEqual(blobs);
    expect(await data(commands.fetchEmojiSet(scopeId, blobs.coordinate))).toEqual(blobs);
    expect(await data(commands.syncEmojiSets(scopeId, "", false))).toEqual({ discovered: 2, updated: 0, complete: true });
    expect(await data(commands.syncEmojiSets(scopeId, "blob", false))).toBeNull();
    // An author's are read whenever they are searched for: a whole key names one.
    expect(await data(commands.syncEmojiSets(scopeId, ` ${blobs.authorPubkeyHex} `, false))).toMatchObject({ discovered: 2 });
    expect(await data(commands.syncEmojiSets(scopeId, alice?.npub ?? "", false))).toMatchObject({ discovered: 2 });
    expect(await data(commands.syncEmojiSets(scopeId, "npub1qqq", false))).toBeNull();
    expect(await data(commands.syncEmojiSets(scopeId, "", true))).toMatchObject({ discovered: 2 });
    expect(blobs.hosts).toEqual(["emoji.example"]);
    expect((await data(commands.userEmojiList(scopeId))).sets).toEqual([blobs]);
    const version = blobs.eventIdHex;
    expect(await data(commands.fetchEmojiSetAsset(scopeId, blobs.coordinate, version, "wave"))).toMatchObject({
      shortcode: "wave",
      mime: "image/png",
    });
    expect(await data(commands.fetchEmojiSetCover(scopeId, blobs.coordinate, version))).toMatchObject({ shortcode: null });

    const result = await data(commands.installEmojiSet(scopeId, blobs.coordinate, version));
    expect(result).toMatchObject({
      installedCount: 2,
      skipped: [{ position: 2, shortcode: null, reason: "invalidShortcode" }],
      set: { installed: { eventIdHex: version, emojiCount: 2, updateAvailable: false } },
    });
    const picker = library().installedEmoji;
    expect(picker.map(({ shortcode }) => shortcode)).toEqual(["wave", "blob_cat"]);
    const read = await data(commands.readInstalledCustomEmoji(scopeId, blobs.coordinate, "wave"));
    expect(read).toEqual({ emoji: picker[0], pictureId: picker[0]?.sha256 });
    expect(await data(commands.uninstallEmojiSet(scopeId, blobs.coordinate))).toBe(true);
    expect(await data(commands.uninstallEmojiSet(scopeId, blobs.coordinate))).toBe(false);
    expect(await commands.readInstalledCustomEmoji(scopeId, blobs.coordinate, "wave")).toEqual(
      fail({ code: "EmojiSetNotFound" }),
    );
  });

  it("says which shortcodes another installed set has too", async () => {
    const opened = await open();
    const { commands, scopeId, blobs, letters } = opened;
    const library = await follow(opened);
    for (const set of [blobs, letters]) {
      await data(commands.installEmojiSet(scopeId, set.coordinate, set.eventIdHex));
    }
    expect(library().installedEmoji.map(({ shortcode, shortcodeCollision }) => [shortcode, shortcodeCollision])).toEqual([
      ["wave", true],
      ["blob_cat", false],
      ["wave", true],
      ["ok", false],
    ]);
  });

  it("that changed since it was shown, or is unknown, is refused", async () => {
    const { commands, scopeId, blobs, letters } = await open();
    const { coordinate, eventIdHex } = blobs;
    const changed = fail({ code: "EmojiSetChanged", currentEventIdHex: eventIdHex });
    expect(await commands.installEmojiSet(scopeId, coordinate, unknownVersion)).toEqual(changed);
    expect(await commands.fetchEmojiSetAsset(scopeId, coordinate, unknownVersion, "wave")).toEqual(changed);
    expect(await commands.fetchEmojiSetCover(scopeId, coordinate, unknownVersion)).toEqual(changed);
    const none = fail({ code: "EmojiSetNotFound" });
    expect(await commands.fetchEmojiSetAsset(scopeId, coordinate, eventIdHex, "unknown")).toEqual(none);
    expect(await commands.fetchEmojiSetCover(scopeId, letters.coordinate, letters.eventIdHex)).toEqual(none);
    const unknown = `30030:${"ab".repeat(32)}:none`;
    expect(await commands.installEmojiSet(scopeId, unknown, eventIdHex)).toEqual(none);
    expect(await commands.fetchEmojiSet(scopeId, unknown)).toEqual(none);
    expect(await data(commands.emojiSet(scopeId, unknown))).toBeNull();
    for (const bad of ["", "nothing", "30031:abc:x"]) {
      expect(await commands.fetchEmojiSet(scopeId, bad)).toMatchObject({ error: { code: "InvalidEmojiSet" } });
    }
  });

  it("says in the library how far its install is, and is cancelled", async () => {
    const opened = await open();
    const { backend, commands, scopeId, blobs, letters } = opened;
    const library = await follow(opened);
    const install = () => commands.installEmojiSet(scopeId, blobs.coordinate, blobs.eventIdHex);
    backend.holdInstalls(true);
    const first = install();
    await Promise.resolve();
    expect(library().installs).toEqual([
      { coordinate: blobs.coordinate, progress: { completedEmoji: 0, totalEmoji: 2, transferredBytes: 0 } },
    ]);
    expect(await install()).toMatchObject(runtimeError);
    await data(commands.cancelEmojiSetInstall(scopeId, blobs.coordinate));
    expect(await first).toEqual(fail({ code: "EmojiSetInstallCancelled" }));
    expect(library().installs).toEqual([]);
    expect(await data(commands.emojiSets(scopeId, true, null, null))).toEqual([]);
    await data(commands.cancelEmojiSetInstall(scopeId, letters.coordinate));

    const second = install();
    await Promise.resolve();
    backend.holdInstalls(false);
    expect((await data(second)).installedCount).toBe(2);
    expect(library().sets?.map(({ coordinate }) => coordinate)).toEqual([blobs.coordinate]);
    expect(library().installedEmoji.map(({ shortcode }) => shortcode)).toEqual(["wave", "blob_cat"]);
    await data(commands.uninstallEmojiSet(scopeId, blobs.coordinate));
    expect(library()).toMatchObject({ sets: [], installedEmoji: [] });

    // The account's scope takes its installs with it.
    backend.holdInstalls(true);
    const third = install();
    await Promise.resolve();
    await data(commands.activateAccountScope(bob.npub));
    backend.holdInstalls(false);
    expect(await third).toEqual(fail({ code: "EmojiSetInstallCancelled" }));
  });
});

describe("a command", () => {
  it("is refused after a switch of accounts, and reads wait while the runtime is suspended", async () => {
    const { backend, commands, scopeId, cats, blobs } = await open();
    const reads = () => [
      commands.stickerPacks(scopeId, false, null, null),
      commands.stickerPack(scopeId, cats.coordinate),
      commands.stickerPackShareLink(scopeId, cats.coordinate),
      commands.fetchStickerAsset(scopeId, refOf(cats)),
      commands.emojiSets(scopeId, false, null, null),
      commands.emojiSet(scopeId, blobs.coordinate),
      commands.readInstalledCustomEmoji(scopeId, blobs.coordinate, "wave"),
    ];
    const asked = () => [
      commands.syncStickerPacks(scopeId, true),
      commands.fetchStickerPack(scopeId, cats.coordinate),
      commands.installStickerPack(scopeId, cats.coordinate),
      commands.uninstallStickerPack(scopeId, cats.coordinate),
      commands.sendSticker(scopeId, ana, refOf(cats), null),
      commands.syncEmojiSets(scopeId, "", true),
      commands.fetchEmojiSet(scopeId, blobs.coordinate),
      commands.userEmojiList(scopeId),
      commands.installEmojiSet(scopeId, blobs.coordinate, blobs.eventIdHex),
      commands.uninstallEmojiSet(scopeId, blobs.coordinate),
      commands.fetchEmojiSetAsset(scopeId, blobs.coordinate, blobs.eventIdHex, "wave"),
      commands.fetchEmojiSetCover(scopeId, blobs.coordinate, blobs.eventIdHex),
    ];
    backend.setRuntimePhase("suspended");
    for (const answer of await Promise.all(reads())) expect(answer).toMatchObject({ error: { code: "runtimeUnavailable" } });
    for (const answer of await Promise.all(asked())) expect(answer.status).toBe("ok");
    backend.setRuntimePhase("running");
    await commands.activateAccountScope(bob.npub);
    const controls = [commands.cancelEmojiSetInstall(scopeId, blobs.coordinate)];
    for (const answer of await Promise.all([...reads(), ...asked(), ...controls])) {
      expect(answer).toMatchObject({ error: { code: "scopeClosed" } });
    }
  });

  it("sends what Rust expects, and pictures are addresses of Rust's", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return null;
    });
    const { commands } = createTauriBackend();
    const scopeId = "1";
    const stickerRef = { packCoordinate: "pack", shortcode: "a", plaintextSha256: "hash" };
    const page = { installedOnly: true, search: "x", limit: 5 };
    const version = { coordinate: "set", expectedEventIdHex: "ef" };
    await commands.sendSticker(scopeId, "ab", stickerRef, "cd");
    await commands.stickerPacks(scopeId, true, "x", 5);
    await commands.fetchStickerAsset(scopeId, stickerRef);
    await commands.installStickerPack(scopeId, "pack");
    await commands.emojiSets(scopeId, true, "x", 5);
    await commands.installEmojiSet(scopeId, "set", "ef");
    await commands.cancelEmojiSetInstall(scopeId, "set");
    await commands.syncStickerPacks(scopeId, true);
    await commands.syncEmojiSets(scopeId, "x", false);
    await commands.fetchEmojiSetAsset(scopeId, "set", "ef", "a");
    await commands.fetchEmojiSetCover(scopeId, "set", "ef");
    await commands.readInstalledCustomEmoji(scopeId, "set", "a");
    expect(calls).toEqual([
      ["send_sticker", { scopeId, groupIdHex: "ab", stickerRef, replyTo: "cd" }],
      ["sticker_packs", { scopeId, ...page }],
      ["fetch_sticker_asset", { scopeId, stickerRef }],
      ["install_sticker_pack", { scopeId, input: "pack" }],
      ["emoji_sets", { scopeId, ...page }],
      ["install_emoji_set", { scopeId, ...version }],
      ["cancel_emoji_set_install", { scopeId, coordinate: "set" }],
      ["sync_sticker_packs", { scopeId, force: true }],
      ["sync_emoji_sets", { scopeId, search: "x", force: false }],
      ["fetch_emoji_set_asset", { scopeId, ...version, shortcode: "a" }],
      ["fetch_emoji_set_cover", { scopeId, ...version }],
      ["read_installed_custom_emoji", { scopeId, coordinate: "set", shortcode: "a" }],
    ]);
    // The bytes of a picture do not cross.
    expectTypeOf<keyof StickerAsset>().toEqualTypeOf<"sticker" | "pictureId">();
    expectTypeOf<EmojiSetAsset["pictureId"]>().toEqualTypeOf<string>();
    expectTypeOf<EmojiSet["eventIdHex"]>().toEqualTypeOf<string>();
  });

  it("answers with its errors, typed", async () => {
    const changed = fail({ code: "EmojiSetChanged", currentEventIdHex: "ef" });
    mockIPC(() => Promise.reject(changed.error));
    expect(await createTauriBackend().commands.installEmojiSet("1", "set", "cd")).toEqual(changed);
    const { backend, commands, scopeId, cats } = await open();
    backend.fail("installStickerPack", { code: "StickerNetwork", details: "offline" });
    expect(await commands.installStickerPack(scopeId, cats.coordinate)).toMatchObject({ error: { code: "StickerNetwork" } });
  });
});
