// SPDX-License-Identifier: AGPL-3.0-only
// Each account's library of sticker packs and emoji sets, as core/crates/domain/src/conversation/emoji/library.rs keeps
// it: the areas of stickers, emoji and attachments say what they have, and when it changed.
import type { EmojiSet, InstalledCustomEmoji, Library, SetInstall, StickerPack } from "../backend";
import type { FakeSubscriptionState } from "./subscriptions";

export interface FakeLibraryState {
  /** What the areas have for an account: its installed packs and sets, and whether pictures download by themselves. */
  readers: {
    packs(accountIdHex: string): StickerPack[];
    sets(accountIdHex: string): EmojiSet[];
    installedEmoji(accountIdHex: string): InstalledCustomEmoji[];
    images(accountIdHex: string): boolean;
  };
  /** The installs of sets under way, by account. */
  installs: Map<string, SetInstall[]>;
  /** The scopes whose relays were read once: for packs, and for the newest sets. */
  synced: { packs: Set<string>; sets: Set<string> };
  library(accountIdHex: string): Library;
  follow(subId: string, accountIdHex: string): void;
  /** Sends the library again to those who follow the account's, or everyone's when it is not said. */
  changed(accountIdHex?: string): void;
}

export function createFakeLibrary(subscriptions: FakeSubscriptionState): FakeLibraryState {
  const followers = new Map<string, string>();
  const state: FakeLibraryState = {
    readers: { packs: () => [], sets: () => [], installedEmoji: () => [], images: () => false },
    installs: new Map(),
    synced: { packs: new Set(), sets: new Set() },
    library(accountIdHex) {
      const { packs, sets, installedEmoji, images } = state.readers;
      const installed = packs(accountIdHex);
      return {
        packs: installed,
        syncingPacks: false,
        sets: sets(accountIdHex),
        installedEmoji: installedEmoji(accountIdHex),
        installs: state.installs.get(accountIdHex) ?? [],
        automaticPacks: images(accountIdHex) ? installed.map(({ coordinate }) => coordinate) : [],
      };
    },
    follow(subId, accountIdHex) {
      followers.set(subId, accountIdHex);
    },
    changed(accountIdHex) {
      const open = new Set(subscriptions.openSubscriptions().map(({ subId }) => subId));
      for (const [subId, owner] of followers) {
        if (!open.has(subId)) followers.delete(subId);
        else if (accountIdHex === undefined || owner === accountIdHex) {
          subscriptions.sendUpdate(subId, { latest: () => state.library(owner) });
        }
      }
    },
  };
  return state;
}
