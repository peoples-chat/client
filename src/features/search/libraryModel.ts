// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/SharedMediaLibraryView.swift (SharedMediaLibraryViewModel)
// and whitenoise-ios/whitenoise-ios/Conversation/AttachmentHistoryPager.swift
// The attachments of a chat, page by page from the newest, and the links of its messages. A page and where the next one
// starts are kept together once the screen took the page.
import type { AttachmentEntry, Backend } from "../../backend/backend";
import { galleryEntries } from "../../backend/attachments";
import { unwrap } from "../../backend/call";
import { historyPages } from "./engine";
import {
  itemsOf,
  LINK_SCAN_MESSAGE_LIMIT,
  type LinkItem,
  linkItems,
  type LinkScanRecord,
  linkScanRecord,
  type SharedMediaItem,
} from "./sharedMedia";

export const HISTORY_PAGE_LIMIT = 100;
/** Pages read past while each holds only custom emoji, so that a long run of them leaves the gallery not empty. */
export const MAX_FILTERED_PAGE_HOPS = 20;
/** How often an open library asks whether something was added. */
export const VERSION_POLL_MS = 2000;

export interface SharedMediaState {
  items: SharedMediaItem[];
  loading: boolean;
  didLoad: boolean;
  loadError: boolean;
  hasMore: boolean;
  /** Something was sent since the first page: Refresh shows it. */
  hasNewAttachments: boolean;
  links: LinkItem[];
  loadingLinks: boolean;
  didLoadLinks: boolean;
  linksError: boolean;
  linksTruncated: boolean;
}

const empty: SharedMediaState = {
  items: [],
  loading: false,
  didLoad: false,
  loadError: false,
  hasMore: false,
  hasNewAttachments: false,
  links: [],
  loadingLinks: false,
  didLoadLinks: false,
  linksError: false,
  linksTruncated: false,
};

/** The first page shows a spinner until it is there. */
export const waitingForFirstPage = (state: SharedMediaState) =>
  state.items.length === 0 && (state.loading || (!state.didLoad && !state.loadError));

export const waitingForFirstLinkScan = (state: SharedMediaState) =>
  state.links.length === 0 && (state.loadingLinks || (!state.didLoadLinks && !state.linksError));

class Stale extends Error {}

interface Pager {
  /** The version of the first page: what changed is asked against it. */
  baseline: string | null;
  cursor: string | null;
  canLoadMore: boolean;
}

const fresh = (): Pager => ({ baseline: null, cursor: null, canLoadMore: true });

export function createSharedMediaLibrary(backend: Backend, scopeId: string, groupIdHex: string) {
  let state = empty;
  const listeners = new Set<() => void>();
  let pager = fresh();
  /** Each load and reset counts on; an answer of an older one is dropped. */
  let generation = 0;
  let linkRequest = 0;
  let disposed = false;

  function set(change: Partial<SharedMediaState>) {
    if (disposed) return;
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener();
  }

  function resetPages() {
    pager = fresh();
    set({ items: [], hasNewAttachments: false, didLoad: false, hasMore: false });
  }

  /** One page after `position`; a collection that changed under it starts once more from the newest. */
  async function readNext(position: Pager, isCurrent: () => boolean) {
    let from = position;
    for (let attempt = 0; attempt <= 1; attempt += 1) {
      if (!isCurrent()) throw new Stale();
      const read = await unwrap(backend.commands.attachmentHistoryPage(scopeId, groupIdHex, HISTORY_PAGE_LIMIT, from.cursor));
      if (!isCurrent()) throw new Stale();
      if (read.type === "invalidLimit") throw new Error("invalid limit");
      if (read.type === "page") {
        const next: Pager = {
          baseline: from.baseline ?? read.version,
          cursor: read.nextCursor,
          canLoadMore: read.hasMore && read.nextCursor !== null,
        };
        return { entries: read.entries, next };
      }
      resetPages();
      from = fresh();
    }
    throw new Error("the attachments keep changing");
  }

  const library = {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** The first page, the next one with `nextPage`, or all again from the newest with `force`. */
    async load({ force = false, nextPage = false }: { force?: boolean; nextPage?: boolean } = {}) {
      if (state.loading && !force) return;
      if (!force && !nextPage && state.didLoad) return;
      if (nextPage && !(state.didLoad && pager.canLoadMore)) return;
      if (force) {
        generation += 1;
        resetPages();
      }
      const mine = generation;
      const isCurrent = () => !disposed && generation === mine;
      set({ loading: true, loadError: false });
      try {
        let hops = 0;
        for (;;) {
          const { entries, next }: { entries: AttachmentEntry[]; next: Pager } = await readNext(pager, isCurrent);
          pager = next;
          if (galleryEntries(entries).length === 0 && next.canLoadMore && hops < MAX_FILTERED_PAGE_HOPS) {
            hops += 1;
            continue;
          }
          const ids = new Set(state.items.map(({ id }) => id));
          const added = itemsOf(entries).filter(({ id }) => {
            if (ids.has(id)) return false;
            ids.add(id);
            return true;
          });
          set({ items: [...state.items, ...added], didLoad: true, hasMore: next.canLoadMore });
          break;
        }
      } catch (error) {
        if (error instanceof Stale || !isCurrent()) return;
        set({ loadError: true });
      } finally {
        if (isCurrent()) set({ loading: false });
      }
    },

    /** Whether something changed since the first page: added things wait for Refresh, a removal starts again. */
    async refreshVersion() {
      const { baseline } = pager;
      if (state.loading || baseline === null) return;
      const mine = generation;
      try {
        const now = await unwrap(backend.commands.attachmentHistoryVersion(scopeId, groupIdHex, baseline));
        if (disposed || mine !== generation) return;
        if (now.change === "additions") set({ hasNewAttachments: true });
        else if (now.change === "restartRequired") await library.load({ force: true });
      } catch {
        // Refresh says it when reading fails.
      }
    },

    /**
     * Reads the chat's messages from the newest and takes their links. It stops after 2000 messages and says so, never
     * silently.
     */
    async loadLinks({ force = false }: { force?: boolean } = {}) {
      if (!force && (state.loadingLinks || state.didLoadLinks)) return;
      linkRequest += 1;
      const mine = linkRequest;
      const isCurrent = () => !disposed && linkRequest === mine;
      set({ loadingLinks: true, linksError: false });
      try {
        const scanned: LinkScanRecord[] = [];
        let truncated = false;
        for await (const { messages, hasMoreBefore } of historyPages(backend, scopeId, groupIdHex)) {
          if (!isCurrent()) return;
          // Newest first, as the library lists them.
          scanned.push(...[...messages].reverse().map(linkScanRecord));
          if (hasMoreBefore && scanned.length >= LINK_SCAN_MESSAGE_LIMIT) {
            truncated = true;
            break;
          }
        }
        if (!isCurrent()) return;
        set({ links: linkItems(scanned), linksTruncated: truncated, didLoadLinks: true });
      } catch {
        if (isCurrent()) set({ linksError: true });
      } finally {
        if (isCurrent()) set({ loadingLinks: false });
      }
    },

    dispose() {
      disposed = true;
      listeners.clear();
    },
  };
  return library;
}

export type SharedMediaLibraryModel = ReturnType<typeof createSharedMediaLibrary>;
