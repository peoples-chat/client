// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of MDK v0.19.0: crates/marmot-app/src/emoji_sets.rs; what the library says, and when the relays
// are read, those of core/crates/domain/src/api/emoji.rs and conversation/emoji/library.rs.
import { publicKeyOf } from "../../../features/conversation/messages/bech32";
import type {
  EmojiSet,
  EmojiSetAsset,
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
/** As `names_author` in core/crates/domain/src/conversation/emoji/library.rs: only a whole `npub` or hex key. */
function namesAuthor(search: string): boolean {
  const text = search.trim().toLowerCase();
  if (text.startsWith("npub1")) return text.length <= 100 && publicKeyOf(text) !== null;
  return /^[0-9a-f]{64}$/.test(text);
}

/** As `hosts` in core/crates/domain/src/conversation/emoji/mod.rs. */
function hostsOf(addresses: (string | null)[]): string[] {
  const hosts = new Set<string>();
  for (const address of addresses) {
    if (!address) continue;
    try {
      hosts.add(new URL(address).host);
    } catch {
      // Not an address.
    }
  }
  return [...hosts].sort();
}

const hash = (text: string) => [...text].reduce((sum, letter) => (sum * 31 + (letter.codePointAt(0) ?? 0)) >>> 0, 11).toString(16).padStart(64, "0");

/** What the fake's relays have. "Blobs" has an emoji that cannot be used, and both have a `wave`. */
function seedSets(): EmojiSet[] {
  const author = fakePeople[1]?.accountIdHex ?? "";
  const set = (identifier: string, title: string, shortcodes: string[], skipped: EmojiSet["skipped"]): EmojiSet => {
    const imageUrl = identifier === "blobs" ? "https://emoji.example/blobs/cover.png" : null;
    const emoji = shortcodes.map((shortcode) => ({ shortcode, url: `https://emoji.example/${identifier}/${shortcode}.png` }));
    return {
      coordinate: `30030:${author}:${identifier}`,
      kind: 30030,
      authorPubkeyHex: author,
      identifier,
      eventIdHex: hash(identifier),
      createdAt: 1_772_000_000,
      title,
      description: null,
      imageUrl,
      emoji,
      hosts: hostsOf([imageUrl, ...emoji.map(({ url }) => url)]),
      skipped,
      skippedCount: skipped.length,
      installed: null,
    };
  };
  return [
    set("blobs", "Blobs", ["wave", "blob_cat"], [{ position: 2, shortcode: null, reason: "invalidShortcode" }]),
    set("letters", "Letters", ["wave", "ok"], []),
  ];
}

export const emoji = ((context: FakeContext) => {
  const { inScope } = scopedCommands(context);
  const { library } = context;
  const accounts = new Map<string, EmojiSet[]>();
  /** How a held install is finished, by the set's coordinate. */
  const installs = new Map<string, (cancelled: boolean) => void>();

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

  library.readers.sets = (accountIdHex) => setsOf(accountIdHex).filter((set) => set.installed !== null);
  library.readers.installedEmoji = installedEmoji;

  /** Says in the library that an install is under way, or no longer. */
  function said(accountIdHex: string, coordinate: string, total: number | null) {
    const others = (library.installs.get(accountIdHex) ?? []).filter((install) => install.coordinate !== coordinate);
    const progress = { completedEmoji: 0, totalEmoji: total ?? 0, transferredBytes: 0 };
    library.installs.set(accountIdHex, total === null ? others : [...others, { coordinate, progress }]);
    library.changed(accountIdHex);
  }

  /** Waits while a test holds installs. Answers whether the install was cancelled. */
  async function underWay(coordinate: string): Promise<boolean> {
    if (!context.installs.held) return false;
    return new Promise((resolve) => {
      installs.set(coordinate, (cancelled) => {
        installs.delete(coordinate);
        resolve(cancelled);
      });
    });
  }
  context.installs.onRelease(() => [...installs.values()].forEach((finish) => finish(false)));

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

    async syncEmojiSets(scopeId: string, search: string, force: boolean) {
      return inScope<EmojiSetSyncResult | null>(scopeId, true, (accountIdHex) => {
        const read = { discovered: setsOf(accountIdHex).length, updated: 0, complete: true };
        if (namesAuthor(search)) return ok(read);
        if (library.synced.sets.has(scopeId) && !force) return ok(null);
        library.synced.sets.add(scopeId);
        return ok(read);
      });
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

    async installEmojiSet(scopeId: string, coordinate: string, expectedEventIdHex: string) {
      if (installs.has(coordinate)) return runtimeError("the set is being installed already");
      const shown = inVersion<EmojiSet>(scopeId, coordinate, expectedEventIdHex, (set) => ok(set));
      if (shown.status === "error") return shown;
      const accountIdHex = context.subscriptions.accountOf(scopeId) ?? "";
      said(accountIdHex, coordinate, shown.data.emoji.length);
      const cancelled = await underWay(coordinate);
      said(accountIdHex, coordinate, null);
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
      library.changed(accountIdHex);
      const result: OpenCommandResult<EmojiSetInstallResult> = set
        ? ok({ set, installedCount: all.length, skipped })
        : notFound;
      return result;
    },

    async cancelEmojiSetInstall(scopeId: string, coordinate: string): Promise<OpenCommandResult<null>> {
      if (context.subscriptions.accountOf(scopeId) === undefined) return refused({ code: "scopeClosed" });
      installs.get(coordinate)?.(true);
      return ok(null);
    },

    async uninstallEmojiSet(scopeId: string, coordinate: string) {
      return inSet<boolean>(scopeId, coordinate, true, (set, accountIdHex) => {
        if (!set?.installed) return ok(false);
        change(accountIdHex, set.coordinate, null);
        library.changed(accountIdHex);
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
