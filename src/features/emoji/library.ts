// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise, in whitenoise-ios/whitenoise-ios/Conversation/: Stickers.swift (StickerLibrary,
// StickerAssetStore) and EmojiSets.swift (EmojiSetLibrary, EmojiSetImageStore); whitenoise-mac/whitenoise-mac/Features/
// Stickers/StickerLibrary.swift and EmojiSets/EmojiSetLibrary.swift; whether images come by themselves: whitenoise-ios/
// whitenoise-ios/Core/MediaAutoDownloadPolicy.swift (MediaAutoDownloadStore.shouldAutoDownload)
// One account's sticker packs and emoji sets, as the pickers, the browsers and the timeline share them. It lives as long as
// the scope: another account or a new runtime has another scope id, and so starts empty.
import { useSyncExternalStore } from "react";
import type {
  Backend,
  EmojiSet,
  EmojiSetInstallProgress,
  EmojiSetInstallResult,
  InstalledCustomEmoji,
  Sticker,
  StickerPack,
  StickerRef,
} from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { discoverablePacks, discoverableSets, namesAuthor, suggestedSets } from "./rules";

/** Pictures kept for the screen, as many as White Noise keeps decoded. */
export const stickerPictureLimit = 96;
export const setPictureLimit = 256;
/** How often an install says how far it is. */
export const progressIntervalMs = 200;

export interface LibraryState {
  packs: readonly StickerPack[];
  packsLoaded: boolean;
  /** Reading the relays for the first time. */
  syncingPacks: boolean;
  sets: readonly EmojiSet[];
  installedEmoji: readonly InstalledCustomEmoji[];
  setsLoaded: boolean;
  /** Installs under way, by the set's coordinate. */
  progress: Readonly<Record<string, EmojiSetInstallProgress>>;
  /** Whether pictures are downloaded by themselves. */
  automaticImages: boolean;
}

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
  private state: LibraryState = {
    packs: [],
    packsLoaded: false,
    syncingPacks: false,
    sets: [],
    installedEmoji: [],
    setsLoaded: false,
    progress: {},
    automaticImages: false,
  };
  private readonly listeners = new Set<() => void>();
  private loadingPacks: Promise<void> | null = null;
  private packsSynced = false;
  private syncing: Promise<void> | null = null;
  private loadingSets: Promise<void> | null = null;
  private setsSynced = false;
  private settingsRead = false;
  private permissionReads = 0;
  private unlisten: Promise<(() => void) | null> | null = null;
  private readonly installs = new Map<string, string>();
  private readonly stickerPictures = new Pictures(stickerPictureLimit);
  private readonly setPictures = new Pictures(setPictureLimit);
  private readonly inFlight = new Map<string, Promise<string | null>>();
  private closed = false;

  constructor(
    readonly backend: Backend,
    readonly scopeId: string,
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  snapshot = () => this.state;

  private update(change: Partial<LibraryState>) {
    if (this.closed) return;
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  private get commands() {
    return this.backend.commands;
  }

  /** Ends with the scope: installs are cancelled and nothing more changes. */
  close() {
    this.closed = true;
    void this.unlisten?.then((stop) => stop?.());
    for (const installId of this.installs.values()) void this.commands.cancelEmojiSetInstall(this.scopeId, installId);
    this.installs.clear();
  }

  // Settings

  /**
   * Whether pictures are downloaded by themselves now, by the user's choice for images and the connection
   * (`MediaAutoDownloadStore.shouldAutoDownload(.image)`). Read on first use and again on every change of what may be
   * downloaded; false until known.
   */
  readSettings() {
    if (this.settingsRead || this.closed) return;
    this.settingsRead = true;
    const listening = this.backend.listen("attachmentPermissionChanged", () => this.readImagePermission());
    this.unlisten = listening.then(
      (stop) => {
        if (!this.closed) return stop;
        stop();
        return null;
      },
      () => null,
    );
    this.readImagePermission();
  }

  private readImagePermission() {
    if (this.closed) return;
    this.permissionReads += 1;
    const read = this.permissionReads;
    void unwrap(this.commands.mediaAutoDownloadsNow(this.scopeId, "image")).then(
      (automaticImages) => {
        if (read === this.permissionReads) this.update({ automaticImages });
      },
      () => {
        // The next change asks again; what is shown stays.
      },
    );
  }

  // Sticker packs

  isPackInstalled(coordinate: string) {
    return this.state.packs.some((pack) => pack.coordinate === coordinate);
  }

  /** Reads the installed packs once. */
  loadPacks(): Promise<void> {
    if (this.state.packsLoaded) return Promise.resolve();
    this.loadingPacks ??= this.reloadPacks().finally(() => {
      this.loadingPacks = null;
    });
    return this.loadingPacks;
  }

  /** A failure keeps what is on the screen. */
  async reloadPacks() {
    try {
      const packs = await unwrap(this.commands.stickerPacks(this.scopeId, true, null, null));
      this.update({ packs, packsLoaded: true });
    } catch {
      // Tried again by the next one who asks.
    }
  }

  /** Reads the relays once, or again when `force`d. A caller who comes while it runs waits for it and gets its outcome. */
  async syncPacks(force = false): Promise<void> {
    if (this.syncing) {
      await this.syncing;
      if (!force) return;
    }
    if (this.packsSynced && !force) return;
    const running = (async () => {
      this.update({ syncingPacks: true });
      try {
        await unwrap(this.commands.syncStickerPacks(this.scopeId));
        this.packsSynced = true;
        await this.reloadPacks();
      } finally {
        this.update({ syncingPacks: false });
      }
    })();
    this.syncing = running;
    try {
      await running;
    } finally {
      if (this.syncing === running) this.syncing = null;
    }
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
    await this.reloadPacks();
  }

  async uninstallPack(pack: StickerPack) {
    await unwrap(this.commands.uninstallStickerPack(this.scopeId, pack.coordinate));
    await this.reloadPacks();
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

  /** As a reply when `replyTo` is set: an `e` and a `q` tag naming it, as MDK's own replies (Mac's MessageReplyTags.swift). */
  async sendSticker(groupIdHex: string, sticker: StickerRef, replyTo: string | null) {
    const tags = replyTo === null || replyTo === "" ? [] : [["e", replyTo], ["q", replyTo]];
    return unwrap(this.commands.sendSticker(this.scopeId, groupIdHex, sticker, tags));
  }

  // Emoji sets

  isSetInstalled(coordinate: string) {
    return this.state.sets.some((set) => set.coordinate === coordinate);
  }

  loadSets(): Promise<void> {
    if (this.state.setsLoaded) return Promise.resolve();
    this.loadingSets ??= this.reloadSets().finally(() => {
      this.loadingSets = null;
    });
    return this.loadingSets;
  }

  /** Here only, never the relays. A failure keeps what is on the screen. */
  async reloadSets() {
    try {
      const [sets, installedEmoji] = await Promise.all([
        unwrap(this.commands.emojiSets(this.scopeId, true, null, null)),
        unwrap(this.commands.installedCustomEmoji(this.scopeId)),
      ]);
      this.update({ sets, installedEmoji, setsLoaded: true });
    } catch {
      // Tried again by the next one who asks.
    }
  }

  /** The newest sets from the relays, once, or again when `force`d. A search that names an author always reads theirs. */
  async syncSets(force: boolean, search: string) {
    if (namesAuthor(search)) {
      await unwrap(this.commands.syncEmojiSets(this.scopeId, search.trim()));
      return;
    }
    if (this.setsSynced && !force) return;
    await unwrap(this.commands.syncEmojiSets(this.scopeId, null));
    this.setsSynced = true;
    await this.reloadSets();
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

  /** Installs the version shown, which is also how an update is taken. Says how far it is in `progress`. */
  async installSet(set: EmojiSet): Promise<EmojiSetInstallResult> {
    const { coordinate } = set;
    if (this.installs.has(coordinate)) throw new Error("already installing");
    const installId = `install-${coordinate}-${Date.now()}`;
    this.installs.set(coordinate, installId);
    const start = { completedEmoji: 0, totalEmoji: set.emoji.length, transferredBytes: 0 };
    this.update({ progress: { ...this.state.progress, [coordinate]: start } });
    const poll = setInterval(() => {
      void this.commands.emojiSetInstallProgress(this.scopeId, installId).then((answer) => {
        if (answer.status !== "ok" || !answer.data || this.installs.get(coordinate) !== installId) return;
        this.update({ progress: { ...this.state.progress, [coordinate]: answer.data } });
      });
    }, progressIntervalMs);
    try {
      const result = await unwrap(this.commands.installEmojiSet(this.scopeId, installId, coordinate, set.eventIdHex));
      await this.reloadSets();
      return result;
    } finally {
      clearInterval(poll);
      if (this.installs.get(coordinate) === installId) {
        this.installs.delete(coordinate);
        const { [coordinate]: _, ...others } = this.state.progress;
        this.update({ progress: others });
      }
    }
  }

  cancelInstall(coordinate: string) {
    const installId = this.installs.get(coordinate);
    if (installId) void this.commands.cancelEmojiSetInstall(this.scopeId, installId);
  }

  async uninstallSet(coordinate: string) {
    await unwrap(this.commands.uninstallEmojiSet(this.scopeId, coordinate));
    this.setPictures.forget(`${coordinate}\n`);
    await this.reloadSets();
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
