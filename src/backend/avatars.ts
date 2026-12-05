// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Attachments/AvatarAssetStore.swift (request, load),
// Core/AvatarAssetReads.swift (batches of 16, which pictures can be drawn) and Core/ContactAvatarPayload.swift (a
// person's picture from what is already on screen: the conversation first, then their direct chat)
// The pictures of an account's chats and people. MDK keeps the bytes and Rust serves them; this keeps which picture
// each target has now, and asks MDK for those that are on screen and not fetched yet.
import { useEffect, useSyncExternalStore } from "react";
import type { AvatarAsset, Backend, ConversationHeader, ConversationIdentity } from "./backend";
import { unwrap } from "./call";
import { useOptionalBackend } from "./context";
import { avatarSrc, profilePictureSrc } from "./people";

/** MDK refuses a whole call with more targets (`MAX_AVATAR_BATCH_ITEMS`). */
export const MAX_AVATAR_BATCH = 16;

/** Sorted, each once, in calls MDK accepts. */
export function avatarBatches(targets: Iterable<string>): string[][] {
  const sorted = [...new Set(targets)].sort();
  const batches: string[][] = [];
  for (let start = 0; start < sorted.length; start += MAX_AVATAR_BATCH) {
    batches.push(sorted.slice(start, start + MAX_AVATAR_BATCH));
  }
  return batches;
}

/** MDK serves the previous picture too while a newer one is fetched. */
export const isReadable = (asset: AvatarAsset | null | undefined): asset is AvatarAsset =>
  !!asset?.reference && (asset.availability === "ready" || asset.availability === "stale");

/** Nothing has asked MDK for it yet: it only fetches a picture that something on screen wants. */
const isUnrequested = ({ availability, acquisition }: AvatarAsset) =>
  (availability === "missing" || availability === "stale") && (acquisition === null || acquisition === "idle");

const same = (one: AvatarAsset, other: AvatarAsset) =>
  one.target === other.target &&
  one.reference === other.reference &&
  one.availability === other.availability &&
  one.acquisition === other.acquisition &&
  one.contentRevision === other.contentRevision &&
  one.byteCount === other.byteCount;

/** Where a person's picture was seen. */
export type PersonSource = "conversation" | "directChat";

export interface PersonPicture {
  asset: AvatarAsset | null;
  /** The address their profile names, for when MDK keeps no picture. Only Rust fetches from it. */
  pictureUrl: string | null;
}

export interface AvatarStore {
  /**
   * Takes the pictures a row or a window carries, and asks MDK for those of them that nothing has asked for yet. Call
   * it for what is on screen only.
   */
  load(assets: Iterable<AvatarAsset | null | undefined>): void;
  /** Asks MDK for the pictures of these targets, 16 per call, and keeps what it answers. */
  request(targets: Iterable<string>): Promise<void>;
  /** Remembers whose picture a target is, without asking for it. */
  notePerson(accountIdHex: string, source: PersonSource, picture: PersonPicture): void;
  /** The newest picture known for a target. The same object until it changes. */
  asset(target: string): AvatarAsset | undefined;
  /** A person's picture among those seen: of the open conversation first, then of their direct chat. */
  person(accountIdHex: string): PersonPicture | undefined;
  /** After the cache was cleared: every picture is asked for again when it is next on screen. */
  clear(): void;
  subscribe(listener: () => void): () => void;
}

export function createAvatarStore(backend: Backend, scopeId: string): AvatarStore {
  const assets = new Map<string, AvatarAsset>();
  const people = new Map<string, Partial<Record<PersonSource, { target: string | null; pictureUrl: string | null }>>>();
  const shownPeople = new Map<string, PersonPicture>();
  /** What each target was last asked for as, so that a row that is drawn again does not ask again. */
  const asked = new Map<string, string>();
  const waiting = new Set<string>();
  const listeners = new Set<() => void>();
  let flushing = false;

  const stateOf = (asset: AvatarAsset) => `${asset.availability}/${asset.contentRevision}`;

  function notify() {
    shownPeople.clear();
    for (const listener of listeners) listener();
  }

  /** Whether it changed anything. An answer that is older than what a row brought meanwhile is dropped. */
  function install(asset: AvatarAsset): boolean {
    const known = assets.get(asset.target);
    if (known && (same(known, asset) || BigInt(known.contentRevision) > BigInt(asset.contentRevision))) return false;
    assets.set(asset.target, asset);
    return true;
  }

  async function flush() {
    if (flushing) return;
    flushing = true;
    try {
      while (waiting.size > 0) {
        const targets = [...waiting];
        waiting.clear();
        await store.request(targets);
      }
    } finally {
      flushing = false;
    }
  }

  const store: AvatarStore = {
    load(carried) {
      let changed = false;
      for (const asset of carried) {
        if (!asset) continue;
        changed = install(asset) || changed;
        const newest = assets.get(asset.target) ?? asset;
        if (isUnrequested(newest) && asked.get(newest.target) !== stateOf(newest)) {
          asked.set(newest.target, stateOf(newest));
          waiting.add(newest.target);
        }
      }
      if (changed) notify();
      // After this turn, so that the rows of one screen go in one call.
      if (waiting.size > 0) queueMicrotask(() => void flush());
    },

    async request(targets) {
      for (const batch of avatarBatches(targets)) {
        try {
          const answered = await unwrap(backend.commands.requestAvatarAssets(scopeId, batch));
          if (answered.map(install).some(Boolean)) notify();
        } catch {
          // The initials stay. What is on screen later asks again.
          for (const target of batch) asked.delete(target);
        }
      }
    },

    notePerson(accountIdHex, source, { asset, pictureUrl }) {
      const id = accountIdHex.toLowerCase();
      const changed = asset ? install(asset) : false;
      const seen = people.get(id) ?? {};
      const before = seen[source];
      const target = asset?.target ?? null;
      seen[source] = { target, pictureUrl };
      people.set(id, seen);
      if (changed || before?.target !== target || before?.pictureUrl !== pictureUrl) notify();
    },

    asset: (target) => assets.get(target),

    person(accountIdHex) {
      const id = accountIdHex.toLowerCase();
      const shown = shownPeople.get(id);
      if (shown) return shown;
      const seen = people.get(id);
      if (!seen) return undefined;
      const sources = [seen.conversation, seen.directChat].filter((source) => source !== undefined);
      const known = sources.map(({ target }) => (target === null ? undefined : assets.get(target)));
      const picture: PersonPicture = {
        // One that can be drawn before one that still has to be fetched.
        asset: known.find(isReadable) ?? known.find((asset) => asset !== undefined) ?? null,
        pictureUrl: sources.find(({ pictureUrl }) => pictureUrl !== null)?.pictureUrl ?? null,
      };
      shownPeople.set(id, picture);
      return picture;
    },

    clear() {
      assets.clear();
      asked.clear();
      waiting.clear();
      notify();
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return store;
}

const stores = new WeakMap<Backend, Map<string, AvatarStore>>();

/** The one store of an account's scope. */
export function avatarStore(backend: Backend, scopeId: string): AvatarStore {
  let ofBackend = stores.get(backend);
  if (!ofBackend) {
    ofBackend = new Map();
    stores.set(backend, ofBackend);
  }
  let store = ofBackend.get(scopeId);
  if (!store) {
    store = createAvatarStore(backend, scopeId);
    ofBackend.set(scopeId, store);
  }
  return store;
}

const noStore = () => () => {};

/** The picture to draw: the one MDK keeps, else the one the profile names. */
function srcOf(backend: Backend, scopeId: string, asset: AvatarAsset | null | undefined, pictureUrl: string | null) {
  return avatarSrc(backend, scopeId, asset ?? null) ?? profilePictureSrc(backend, scopeId, pictureUrl);
}

/**
 * Where the picture of a chat or of a person in a conversation is served from, for something that is on screen: null
 * means initials. `scopeId` is null while no account is active.
 */
export function useAvatarSrc(
  scopeId: string | null,
  asset: AvatarAsset | null | undefined,
  pictureUrl: string | null = null,
): string | null {
  const backend = useOptionalBackend();
  const store = backend && scopeId !== null ? avatarStore(backend, scopeId) : null;
  useEffect(() => {
    if (asset) store?.load([asset]);
  }, [store, asset]);
  const target = asset?.target;
  const known = useSyncExternalStore(store?.subscribe ?? noStore, () =>
    target === undefined ? undefined : store?.asset(target),
  );
  if (!backend || scopeId === null) return null;
  return srcOf(backend, scopeId, known ?? asset, pictureUrl);
}

/**
 * What an open conversation carries. Its own picture is in the header, so it is asked for; the pictures of its people are
 * remembered for the rows that list them, and asked for when such a row is shown.
 */
export function useConversationAvatars(
  scopeId: string,
  header: Pick<ConversationHeader, "avatarAsset"> | undefined,
  identities: ReadonlyMap<string, ConversationIdentity> | undefined,
): void {
  const backend = useOptionalBackend();
  const store = backend ? avatarStore(backend, scopeId) : null;
  const asset = header?.avatarAsset;
  useEffect(() => {
    if (asset) store?.load([asset]);
  }, [store, asset]);
  useEffect(() => {
    for (const { accountIdHex, avatar, avatarAsset } of identities?.values() ?? []) {
      store?.notePerson(accountIdHex, "conversation", {
        asset: avatarAsset,
        pictureUrl: avatar.type === "remoteImage" ? avatar.url : null,
      });
    }
  }, [store, identities]);
}

/** The picture of a person as a chat row or the open conversation has it, for a row that only has their id. */
export function usePersonAvatarSrc(scopeId: string | null, accountIdHex: string | null): string | null {
  const backend = useOptionalBackend();
  const store = backend && scopeId !== null ? avatarStore(backend, scopeId) : null;
  const picture = useSyncExternalStore(store?.subscribe ?? noStore, () =>
    accountIdHex === null ? undefined : store?.person(accountIdHex),
  );
  const asset = picture?.asset;
  useEffect(() => {
    if (asset) store?.load([asset]);
  }, [store, asset]);
  if (!backend || scopeId === null || !picture) return null;
  return srcOf(backend, scopeId, asset, picture.pictureUrl);
}
