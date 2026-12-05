// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of MDK v0.19.0: crates/marmot-app/src/emoji_sets.rs.
import type {
  EmojiSet,
  EmojiSetAsset,
  EmojiSetInstallProgress,
  EmojiSetInstallResult,
  EmojiSetSyncResult,
  InstalledCustomEmoji,
  InstalledCustomEmojiAsset,
  OpenCommandResult,
  UserEmojiList,
} from "../../backend";
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import { fakePeople } from "../fixtures";
import { refused, runtimeError, scopedCommands } from "../scoped";

const notFound = fail({ code: "EmojiSetNotFound" });
const picture = { mime: "image/png", width: 64, height: 64, frames: 1 };
const hash = (text: string) => [...text].reduce((sum, letter) => (sum * 31 + (letter.codePointAt(0) ?? 0)) >>> 0, 11).toString(16).padStart(64, "0");

/** What the fake's relays have. "Blobs" has an emoji that cannot be used, and both have a `wave`. */
function seedSets(): EmojiSet[] {
  const author = fakePeople[1]?.accountIdHex ?? "";
  const set = (identifier: string, title: string, shortcodes: string[], skipped: EmojiSet["skipped"]): EmojiSet => ({
    coordinate: `30030:${author}:${identifier}`,
    kind: 30030,
    authorPubkeyHex: author,
    identifier,
    eventIdHex: hash(identifier),
    createdAt: 1_772_000_000,
    title,
    description: null,
    imageUrl: identifier === "blobs" ? "https://emoji.example/blobs/cover.png" : null,
    emoji: shortcodes.map((shortcode) => ({ shortcode, url: `https://emoji.example/${identifier}/${shortcode}.png` })),
    skipped,
    skippedCount: skipped.length,
    installed: null,
  });
  return [
    set("blobs", "Blobs", ["wave", "blob_cat"], [{ position: 2, shortcode: null, reason: "invalidShortcode" }]),
    set("letters", "Letters", ["wave", "ok"], []),
  ];
}

interface Install {
  finish: (cancelled: boolean) => void;
  progress: EmojiSetInstallProgress;
}

export const emoji = ((context: FakeContext) => {
  const { inScope } = scopedCommands(context);
  const accounts = new Map<string, EmojiSet[]>();
  const installs = new Map<string, Install>();

  function setsOf(accountIdHex: string): EmojiSet[] {
    const sets = accounts.get(accountIdHex) ?? seedSets();
    accounts.set(accountIdHex, sets);
    return sets;
  }

  /** A set by its coordinate. The fake does not read an `naddr`. */
  function inSet<Data>(
    scopeId: string,
    input: string,
    userAction: boolean,
    work: (set: EmojiSet | undefined, accountIdHex: string) => OpenCommandResult<Data>,
  ): OpenCommandResult<Data> {
    return inScope(scopeId, userAction, (accountIdHex) => {
      const coordinate = input.trim();
      if (!/^(30030:[0-9a-f]{64}:.*|10030:[0-9a-f]{64}:)$/.test(coordinate)) {
        return fail({ code: "InvalidEmojiSet", details: "invalid emoji set address" });
      }
      return work(setsOf(accountIdHex).find((set) => set.coordinate === coordinate), accountIdHex);
    });
  }

  /** The same for the version the user was shown. */
  function inVersion<Data>(
    scopeId: string,
    coordinate: string,
    eventIdHex: string,
    work: (set: EmojiSet, accountIdHex: string) => OpenCommandResult<Data>,
  ): OpenCommandResult<Data> {
    return inSet(scopeId, coordinate, true, (set, accountIdHex) => {
      if (!set) return notFound;
      if (set.eventIdHex !== eventIdHex) return fail({ code: "EmojiSetChanged", currentEventIdHex: set.eventIdHex });
      return work(set, accountIdHex);
    });
  }

  function change(accountIdHex: string, coordinate: string, installed: EmojiSet["installed"]): EmojiSet | undefined {
    const sets = setsOf(accountIdHex).map((set) => (set.coordinate === coordinate ? { ...set, installed } : set));
    accounts.set(accountIdHex, sets);
    return sets.find((set) => set.coordinate === coordinate);
  }

  function installedEmoji(accountIdHex: string): InstalledCustomEmoji[] {
    const all = setsOf(accountIdHex)
      .filter((set) => set.installed !== null)
      .flatMap((set) =>
        set.emoji.map(({ shortcode, url }) => ({
          setCoordinate: set.coordinate,
          setTitle: set.title,
          authorPubkeyHex: set.authorPubkeyHex,
          shortcode,
          ...picture,
          sha256: hash(url),
          byteLen: 1024,
          shortcodeCollision: false,
        })),
      );
    const uses = (shortcode: string) => all.filter((one) => one.shortcode === shortcode).length;
    return all.map((one) => ({ ...one, shortcodeCollision: uses(one.shortcode) > 1 }));
  }

  /** Waits while a test holds installs. Answers whether the install was cancelled. */
  async function underWay(installId: string, total: number): Promise<boolean> {
    if (!context.installs.held) return false;
    return new Promise((resolve) => {
      const finish = (cancelled: boolean) => {
        installs.delete(installId);
        resolve(cancelled);
      };
      installs.set(installId, { finish, progress: { completedEmoji: 0, totalEmoji: total, transferredBytes: 0 } });
    });
  }
  context.installs.onRelease(() => [...installs.values()].forEach(({ finish }) => finish(false)));

  return {
    async emojiSets(scopeId: string, installedOnly: boolean, search: string | null, limit: number | null) {
      return inScope<EmojiSet[]>(scopeId, false, (accountIdHex) => {
        const needle = search?.trim().toLowerCase() ?? "";
        const found = setsOf(accountIdHex)
          .filter((set) => set.installed !== null || !installedOnly)
          .filter((set) =>
            [set.title ?? "", set.authorPubkeyHex, ...set.emoji.map(({ shortcode }) => shortcode)]
              .join(" ")
              .toLowerCase()
              .includes(needle),
          );
        return ok(found.slice(0, limit ?? 50));
      });
    },

    async emojiSet(scopeId: string, coordinate: string) {
      return inSet<EmojiSet | null>(scopeId, coordinate, false, (set) => ok(set ?? null));
    },

    async syncEmojiSets(scopeId: string, _search: string | null) {
      return inScope<EmojiSetSyncResult>(scopeId, true, (accountIdHex) =>
        ok({ discovered: setsOf(accountIdHex).length, updated: 0, complete: true }),
      );
    },

    async fetchEmojiSet(scopeId: string, input: string) {
      return inSet<EmojiSet>(scopeId, input, true, (set) => (set ? ok(set) : notFound));
    },

    async userEmojiList(scopeId: string) {
      return inScope<UserEmojiList>(scopeId, true, (accountIdHex) =>
        ok({
          eventIdHex: hash(accountIdHex),
          createdAt: 1_772_000_000,
          ownEmoji: null,
          sets: setsOf(accountIdHex).slice(0, 1),
          missingSetCoordinates: [],
          complete: true,
        }),
      );
    },

    async installEmojiSet(scopeId: string, installId: string, coordinate: string, expectedEventIdHex: string) {
      if (installId === "" || installs.has(installId)) return runtimeError("an install needs a name of its own");
      const shown = inVersion<EmojiSet>(scopeId, coordinate, expectedEventIdHex, (set) => ok(set));
      if (shown.status === "error") return shown;
      const accountIdHex = context.subscriptions.accountOf(scopeId) ?? "";
      const cancelled = await underWay(installId, shown.data.emoji.length);
      // The account's scope takes its installs with it.
      if (cancelled || context.subscriptions.accountOf(scopeId) === undefined) {
        return fail({ code: "EmojiSetInstallCancelled" });
      }
      const { eventIdHex, createdAt, emoji: all, skipped } = shown.data;
      const set = change(accountIdHex, shown.data.coordinate, {
        eventIdHex,
        createdAt,
        installedAt: Math.floor(Date.now() / 1000),
        emojiCount: all.length,
        byteLen: all.length * 1024,
        updateAvailable: false,
      });
      const result: OpenCommandResult<EmojiSetInstallResult> = set
        ? ok({ set, installedCount: all.length, skipped })
        : notFound;
      return result;
    },

    async emojiSetInstallProgress(scopeId: string, installId: string): Promise<OpenCommandResult<EmojiSetInstallProgress | null>> {
      if (context.subscriptions.accountOf(scopeId) === undefined) return refused({ code: "scopeClosed" });
      return ok(installs.get(installId)?.progress ?? null);
    },

    async cancelEmojiSetInstall(scopeId: string, installId: string): Promise<OpenCommandResult<null>> {
      if (context.subscriptions.accountOf(scopeId) === undefined) return refused({ code: "scopeClosed" });
      installs.get(installId)?.finish(true);
      return ok(null);
    },

    async uninstallEmojiSet(scopeId: string, coordinate: string) {
      return inSet<boolean>(scopeId, coordinate, true, (set, accountIdHex) => {
        if (!set?.installed) return ok(false);
        change(accountIdHex, set.coordinate, null);
        return ok(true);
      });
    },

    async fetchEmojiSetAsset(scopeId: string, coordinate: string, expectedEventIdHex: string, shortcode: string) {
      return inVersion<EmojiSetAsset>(scopeId, coordinate, expectedEventIdHex, (set) => {
        const found = set.emoji.find((one) => one.shortcode === shortcode);
        if (!found) return notFound;
        return ok({ setCoordinate: set.coordinate, shortcode, ...picture, pictureId: hash(found.url) });
      });
    },

    async fetchEmojiSetCover(scopeId: string, coordinate: string, expectedEventIdHex: string) {
      return inVersion<EmojiSetAsset>(scopeId, coordinate, expectedEventIdHex, (set) => {
        if (set.imageUrl === null) return notFound;
        return ok({ setCoordinate: set.coordinate, shortcode: null, ...picture, pictureId: hash(set.imageUrl) });
      });
    },

    async installedCustomEmoji(scopeId: string) {
      return inScope<InstalledCustomEmoji[]>(scopeId, false, (accountIdHex) => ok(installedEmoji(accountIdHex)));
    },

    async readInstalledCustomEmoji(scopeId: string, coordinate: string, shortcode: string) {
      return inSet<InstalledCustomEmojiAsset>(scopeId, coordinate, false, (set, accountIdHex) => {
        const found = installedEmoji(accountIdHex).find(
          (one) => one.setCoordinate === set?.coordinate && one.shortcode === shortcode,
        );
        return found ? ok({ emoji: found, pictureId: found.sha256 }) : notFound;
      });
    },
  };
}) satisfies FakeArea;
