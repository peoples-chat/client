// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise, in whitenoise-ios/whitenoise-ios/Conversation/: Stickers.swift (StickerAssetStore) and
// EmojiSets.swift (EmojiSetImageStore); whitenoise-mac/whitenoise-mac/Features/Stickers/StickerLibrary.swift and
// EmojiSets/EmojiSetLibrary.swift
// One account's sticker packs and emoji sets, as the core keeps them (core/crates/domain/src/conversation/emoji/
// library.rs), and the pictures the screens were given, as the pickers, the browsers and the timeline share them. It lives
// as long as the scope: another account or a new runtime has another scope id, and so starts empty.
import { useSyncExternalStore } from "react";
import type {
  Backend,
  EmojiSet,
  EmojiSetInstallProgress,
  EmojiSetInstallResult,
  InstalledCustomEmoji,
  Library as Followed,
  Sticker,
  StickerPack,
  StickerRef,
} from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { followSubscription } from "../../backend/subscription";
import { discoverablePacks, discoverableSets, suggestedSets } from "./rules";

/** Pictures kept for the screen, as many as White Noise keeps decoded. */
export const stickerPictureLimit = 96;
export const setPictureLimit = 256;

/** The core's library (`openLibrary`), as the screens read it. */
export interface LibraryState {
  packs: readonly StickerPack[];
  packsLoaded: boolean;
  /** Reading the relays for packs. */
  syncingPacks: boolean;
  sets: readonly EmojiSet[];
  installedEmoji: readonly InstalledCustomEmoji[];
  setsLoaded: boolean;
  /** Installs under way, by the set's coordinate. */
  progress: Readonly<Record<string, EmojiSetInstallProgress>>;
  /** The packs whose stickers load without a tap. */
  automaticPacks: readonly string[];
}

const stateOf = (library: Followed): LibraryState => ({
  packs: library.packs ?? [],
  packsLoaded: library.packs !== null,
  syncingPacks: library.syncingPacks,
  sets: library.sets ?? [],
  installedEmoji: library.installedEmoji,
  setsLoaded: library.sets !== null,
  progress: Object.fromEntries(library.installs.map(({ coordinate, progress }) => [coordinate, progress])),
  automaticPacks: library.automaticPacks,
});

type Picture = { url: string; sticker?: Sticker } | { failed: true };

/** A bounded map: the oldest goes first. */
class Pictures {
  private readonly entries = new Map<string, Picture>();
  constructor(private readonly limit: number) {}
  get(key: string) {
    return this.entries.get(key);
  }
  set(key: string, picture: Picture) {
    this.entries.delete(key);
    this.entries.set(key, picture);
    while (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value ?? "");
  }
  delete(key: string) {
    this.entries.delete(key);
  }
  forget(prefix: string) {
    for (const key of [...this.entries.keys()]) if (key.startsWith(prefix)) this.entries.delete(key);
  }
}

export const stickerKey = ({ packCoordinate, shortcode, plaintextSha256 }: StickerRef) =>
  `${packCoordinate}\n${shortcode}\n${plaintextSha256}`;

export type SetPicture =
  | { type: "installed"; coordinate: string; shortcode: string; sha256: string }
  | { type: "preview"; coordinate: string; eventIdHex: string; shortcode: string | null };

const setPictureKey = (source: SetPicture) =>
  source.type === "installed"
    ? `${source.coordinate}\ninstalled\n${source.shortcode}\n${source.sha256}`
    : `${source.coordinate}\npreview\n${source.eventIdHex}\n${source.shortcode ?? ""}`;

export class Library {
  private state: LibraryState = stateOf({
    packs: null,
    syncingPacks: false,
    sets: null,
    installedEmoji: [],
    installs: [],
    automaticPacks: [],
  });
  private readonly listeners = new Set<() => void>();
  /** Stops following the core's library; null until something subscribed. */
  private stop: (() => void) | null = null;
  private readonly stickerPictures = new Pictures(stickerPictureLimit);
  private readonly setPictures = new Pictures(setPictureLimit);
  private readonly inFlight = new Map<string, Promise<string | null>>();
  private closed = false;

  constructor(
    readonly backend: Backend,
    readonly scopeId: string,
  ) {}

  /** The first one who subscribes starts following the core's library. */
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    this.follow();
    return () => this.listeners.delete(listener);
  };
  snapshot = () => this.state;

  /** Follows the core's library, once. */
  follow() {
    if (this.stop !== null || this.closed) return;
    const { backend, scopeId } = this;
    const changed = (library: Followed) => {
      if (this.closed) return;
      this.state = stateOf(library);
      for (const listener of this.listeners) listener();
    };
    this.stop = followSubscription<Followed>(backend, (channel) => backend.commands.openLibrary(scopeId, channel), {
      onSnapshot: changed,
      onUpdate: changed,
    });
  }

  private get commands() {
    return this.backend.commands;
  }

  /** Ends with the scope: nothing more changes. The core cancels the scope's installs. */
  close() {
    this.closed = true;
    this.stop?.();
  }

  // Sticker packs

  isPackInstalled(coordinate: string) {
    return this.state.packs.some((pack) => pack.coordinate === coordinate);
  }

  /** Reads the relays once a session, or again when `force`d. */
  async syncPacks(force = false): Promise<void> {
    await unwrap(this.commands.syncStickerPacks(this.scopeId, force));
  }

  async discoverPacks(search: string): Promise<StickerPack[]> {
    const query = search.trim();
    const found = await unwrap(this.commands.stickerPacks(this.scopeId, false, query === "" ? null : query, null));
    return discoverablePacks(found, new Set(this.state.packs.map(({ coordinate }) => coordinate)));
  }

  lookUpPack(input: string) {
    return unwrap(this.commands.fetchStickerPack(this.scopeId, input));
  }

  async installPack(pack: StickerPack) {
    await unwrap(this.commands.installStickerPack(this.scopeId, pack.coordinate));
  }

  async uninstallPack(pack: StickerPack) {
    await unwrap(this.commands.uninstallStickerPack(this.scopeId, pack.coordinate));
  }

  packLink(pack: StickerPack) {
    return unwrap(this.commands.stickerPackShareLink(this.scopeId, pack.coordinate));
  }

  // Sticker pictures

  stickerPicture(sticker: StickerRef): Picture | undefined {
    return this.stickerPictures.get(stickerKey(sticker));
  }

  /** The picture's address. One that failed stays failed until `retry`, so that scrolling never asks its server again. */
  async loadSticker(sticker: StickerRef, retry = false): Promise<{ url: string; sticker?: Sticker } | null> {
    const key = stickerKey(sticker);
    const known = this.stickerPictures.get(key);
    if (known && (!retry || "url" in known)) return "url" in known ? known : null;
    await this.shared(`sticker\n${key}`, async () => {
      try {
        const asset = await unwrap(this.commands.fetchStickerAsset(this.scopeId, sticker));
        const url = this.backend.stickerUrl(this.scopeId, asset.pictureId);
        this.stickerPictures.set(key, { url, sticker: asset.sticker });
        return url;
      } catch {
        this.stickerPictures.set(key, { failed: true });
        return null;
      }
    });
    const loaded = this.stickerPictures.get(key);
    return loaded && "url" in loaded ? loaded : null;
  }

  /** The web view could not show it: the picture is fetched again next time. */
  forgetSticker(sticker: StickerRef) {
    this.stickerPictures.delete(stickerKey(sticker));
  }

  private shared(key: string, load: () => Promise<string | null>): Promise<string | null> {
    const running = this.inFlight.get(key);
    if (running) return running;
    const started = load().finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, started);
    return started;
  }

  /** As an answer to `replyTo` when it is set. */
  async sendSticker(groupIdHex: string, sticker: StickerRef, replyTo: string | null) {
    return unwrap(this.commands.sendSticker(this.scopeId, groupIdHex, sticker, replyTo));
  }

  // Emoji sets

  isSetInstalled(coordinate: string) {
    return this.state.sets.some((set) => set.coordinate === coordinate);
  }

  /** The newest sets from the relays, once a session or again when `force`d; an author's whenever the search names one. */
  async syncSets(force: boolean, search: string) {
    await unwrap(this.commands.syncEmojiSets(this.scopeId, search, force));
  }

  async discoverSets(search: string): Promise<EmojiSet[]> {
    const query = search.trim();
    const found = await unwrap(this.commands.emojiSets(this.scopeId, false, query === "" ? null : query, null));
    return discoverableSets(found, new Set(this.state.sets.map(({ coordinate }) => coordinate)));
  }

  async suggestedSets(): Promise<EmojiSet[]> {
    const list = await unwrap(this.commands.userEmojiList(this.scopeId));
    return suggestedSets(list, new Set(this.state.sets.map(({ coordinate }) => coordinate)));
  }

  lookUpSet(input: string) {
    return unwrap(this.commands.fetchEmojiSet(this.scopeId, input));
  }

  /** The stored version now, for a screen whose copy is old. */
  currentSet(coordinate: string) {
    return unwrap(this.commands.emojiSet(this.scopeId, coordinate));
  }

  /** Installs the version shown, which is also how an update is taken. The library says how far it is. */
  installSet(set: EmojiSet): Promise<EmojiSetInstallResult> {
    return unwrap(this.commands.installEmojiSet(this.scopeId, set.coordinate, set.eventIdHex));
  }

  cancelInstall(coordinate: string) {
    void this.commands.cancelEmojiSetInstall(this.scopeId, coordinate);
  }

  async uninstallSet(coordinate: string) {
    await unwrap(this.commands.uninstallEmojiSet(this.scopeId, coordinate));
    this.setPictures.forget(`${coordinate}\n`);
  }

  // Emoji set pictures

  setPicture(source: SetPicture): Picture | undefined {
    return this.setPictures.get(setPictureKey(source));
  }

  /** An installed one is read here; a preview asks its host, so only for a set the user opened. */
  loadSetPicture(source: SetPicture, retry = false): Promise<string | null> {
    const key = setPictureKey(source);
    const known = this.setPictures.get(key);
    if (known && "url" in known) return Promise.resolve(known.url);
    if (known && !retry) return Promise.resolve(null);
    return this.shared(`set\n${key}`, async () => {
      try {
        const { commands, scopeId } = this;
        const { pictureId } =
          source.type === "installed"
            ? await unwrap(commands.readInstalledCustomEmoji(scopeId, source.coordinate, source.shortcode))
            : await unwrap(
                source.shortcode === null
                  ? commands.fetchEmojiSetCover(scopeId, source.coordinate, source.eventIdHex)
                  : commands.fetchEmojiSetAsset(scopeId, source.coordinate, source.eventIdHex, source.shortcode),
              );
        const url = this.backend.stickerUrl(this.scopeId, pictureId);
        this.setPictures.set(key, { url });
        return url;
      } catch {
        this.setPictures.set(key, { failed: true });
        return null;
      }
    });
  }
}

const libraries = new WeakMap<Backend, Map<string, Library>>();

/** The library of a scope. One of an earlier scope of the same back end is closed. */
export function libraryOf(backend: Backend, scopeId: string): Library {
  const known = libraries.get(backend) ?? new Map<string, Library>();
  libraries.set(backend, known);
  const existing = known.get(scopeId);
  if (existing) return existing;
  for (const other of known.values()) other.close();
  known.clear();
  const library = new Library(backend, scopeId);
  known.set(scopeId, library);
  return library;
}

export function useLibrary(scopeId: string): [Library, LibraryState] {
  const library = libraryOf(useBackend(), scopeId);
  return [library, useSyncExternalStore(library.subscribe, library.snapshot)];
}
