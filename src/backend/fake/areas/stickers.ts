// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of MDK v0.19.0: crates/marmot-app/src/stickers.rs; the library, and when the relays are read,
// those of core/crates/domain/src/api/stickers.rs.
import type {
  ChannelId,
  Library,
  OpenCommandResult,
  SendSummary,
  Sticker,
  StickerAsset,
  StickerPack,
  StickerRef,
  StickerSyncResult,
} from "../../backend";
import { isLeft } from "../chats";
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import { fakePeople } from "../fixtures";
import { refused, runtimeError, scopedCommands, summaryOf } from "../scoped";
import { replyOf } from "./polls";

const LINK = "https://sonarprivacy.xyz/stickers";
const invalid = (details: string) => fail({ code: "InvalidSticker", details });
const notFound = fail({ code: "StickerNotFound" });
const hash = (text: string) => [...text].reduce((sum, letter) => (sum * 31 + (letter.codePointAt(0) ?? 0)) >>> 0, 7).toString(16).padStart(64, "0");

/** What the fake's relays have. The first is installed at first. */
function seedPacks(): StickerPack[] {
  const author = fakePeople[0]?.accountIdHex ?? "";
  const pack = (identifier: string, title: string, emoji: string[]): StickerPack => {
    const coordinate = `30031:${author}:${identifier}`;
    const stickers = emoji.map((text, index): Sticker => {
      const plaintextSha256 = hash(`${identifier}${index}`);
      return {
        packCoordinate: coordinate,
        shortcode: `${identifier}_${index + 1}`,
        url: `https://stickers.example/${plaintextSha256}.png`,
        plaintextSha256,
        mime: "image/png",
        width: 256,
        height: 256,
        alt: null,
        emoji: text,
      };
    });
    return {
      coordinate,
      authorPubkeyHex: author,
      identifier,
      eventIdHex: hash(coordinate),
      createdAt: 1_772_000_000,
      title,
      description: null,
      cover: stickers[0] ?? null,
      stickers,
      license: null,
      installed: identifier === "cats",
    };
  };
  return [pack("cats", "Everyday cats", ["😺", "😹", "😻", "🙀"]), pack("garden", "In the garden", ["🌱", "🌻", "🐝"])];
}

export const stickers = ((context: FakeContext) => {
  const { conversations, library, subscriptions } = context;
  const { inScope, inChat } = scopedCommands(context);
  const accounts = new Map<string, StickerPack[]>();

  function packsOf(accountIdHex: string): StickerPack[] {
    const packs = accounts.get(accountIdHex) ?? seedPacks();
    accounts.set(accountIdHex, packs);
    return packs;
  }
  library.readers.packs = (accountIdHex) => packsOf(accountIdHex).filter((pack) => pack.installed);

  /** A pack by its coordinate or link. The fake does not read an `naddr`. */
  function inPack<Data>(
    scopeId: string,
    input: string,
    userAction: boolean,
    work: (pack: StickerPack | undefined, replace: (installed: boolean) => StickerPack) => OpenCommandResult<Data>,
  ): OpenCommandResult<Data> {
    return inScope(scopeId, userAction, (accountIdHex) => {
      const coordinate = coordinateIn(input);
      if (coordinate === null) return invalid("invalid sticker pack link");
      const packs = packsOf(accountIdHex);
      const index = packs.findIndex((pack) => pack.coordinate === coordinate);
      const pack = packs[index];
      return work(pack, (installed) => {
        const changed = { ...(pack as StickerPack), installed };
        packs[index] = changed;
        library.changed(accountIdHex);
        return changed;
      });
    });
  }

  const stickerOf = (accountIdHex: string, ref: StickerRef) =>
    packsOf(accountIdHex)
      .find((pack) => pack.coordinate === ref.packCoordinate)
      ?.stickers.find(({ shortcode, plaintextSha256 }) => shortcode === ref.shortcode && plaintextSha256 === ref.plaintextSha256);

  return {
    async openLibrary(scopeId: string, channel: ChannelId) {
      const accountIdHex = subscriptions.accountOf(scopeId);
      const snapshot: Library =
        accountIdHex === undefined
          ? { packs: null, syncingPacks: false, sets: null, installedEmoji: [], installs: [], automaticPacks: [] }
          : library.library(accountIdHex);
      // As `LibraryChanges::IN_FLIGHT`: one at a time, the latest library.
      const opened = subscriptions.openSubscription(scopeId, channel, snapshot, 1);
      if (opened.status === "ok" && accountIdHex !== undefined) library.follow(opened.data.subId, accountIdHex);
      return opened;
    },

    async sendSticker(scopeId: string, groupIdHex: string, stickerRef: StickerRef, replyTo: string | null) {
      const reply = replyOf(replyTo);
      if (reply !== null && typeof reply !== "string") return refused(reply);
      return inChat<SendSummary>(scopeId, groupIdHex, true, (accountIdHex, group, known) => {
        if (!stickerOf(accountIdHex, stickerRef)) return notFound;
        if (!known) return runtimeError("not found");
        if (isLeft(known.row)) return refused({ code: "GroupRemoved", groupIdHex: group });
        const id = conversations.addOwn(accountIdHex, group, { text: "", tags: [], clientToken: null, replyTo: reply });
        conversations.changeMessage(accountIdHex, group, id, { timeline: { sticker: stickerRef } });
        conversations.publish(accountIdHex, group, id);
        return ok(summaryOf(id));
      });
    },

    async stickerPacks(scopeId: string, installedOnly: boolean, search: string | null, limit: number | null) {
      return inScope<StickerPack[]>(scopeId, false, (accountIdHex) => {
        const needle = search?.trim().toLowerCase() ?? "";
        const found = packsOf(accountIdHex)
          .filter((pack) => pack.installed || !installedOnly)
          .filter((pack) => `${pack.title} ${pack.identifier}`.toLowerCase().includes(needle));
        return ok(found.slice(0, limit ?? 50));
      });
    },

    async stickerPack(scopeId: string, input: string) {
      return inPack<StickerPack | null>(scopeId, input, false, (pack) => ok(pack ?? null));
    },

    async stickerPackShareLink(scopeId: string, coordinate: string) {
      return inScope<string>(scopeId, false, () =>
        coordinateIn(coordinate) === coordinate
          ? ok(`${LINK}?a=${encodeURIComponent(coordinate)}`)
          : invalid("invalid sticker pack coordinate"),
      );
    },

    async syncStickerPacks(scopeId: string, force: boolean) {
      return inScope<StickerSyncResult | null>(scopeId, true, (accountIdHex) => {
        if (library.synced.packs.has(scopeId) && !force) return ok(null);
        library.synced.packs.add(scopeId);
        const packs = packsOf(accountIdHex);
        const installed = packs.filter((pack) => pack.installed).length;
        return ok({ discovered: packs.length, updated: 0, installed, pendingOperations: 0 });
      });
    },

    async fetchStickerPack(scopeId: string, input: string) {
      return inPack<StickerPack>(scopeId, input, true, (pack) => (pack ? ok(pack) : notFound));
    },

    async installStickerPack(scopeId: string, input: string) {
      return inPack<StickerPack>(scopeId, input, true, (pack, replace) => (pack ? ok(replace(true)) : notFound));
    },

    async uninstallStickerPack(scopeId: string, input: string) {
      return inPack<null>(scopeId, input, true, (pack, replace) => {
        if (pack) replace(false);
        return ok(null);
      });
    },

    async fetchStickerAsset(scopeId: string, stickerRef: StickerRef) {
      return inScope<StickerAsset>(scopeId, false, (accountIdHex) => {
        const sticker = stickerOf(accountIdHex, stickerRef);
        return sticker ? ok({ sticker, pictureId: sticker.plaintextSha256 }) : notFound;
      });
    },
  };
}) satisfies FakeArea;

function coordinateIn(input: string): string | null {
  const text = input.trim();
  if (/^30031:[0-9a-f]{64}:.+$/.test(text)) return text;
  if (!text.startsWith(`${LINK}?`)) return null;
  const inner = new URL(text).searchParams.get("a");
  return inner === null ? null : coordinateIn(inner);
}
