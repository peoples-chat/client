// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise, in whitenoise-ios/whitenoise-ios/Conversation/: TranscriptAttachmentHistory.swift
// (TranscriptHistorySlot, TranscriptHistoryPages, TranscriptHistoryState, TranscriptAttachmentHistory)
// What the viewer pages through: the pictures and films of the loaded messages, and before and after them those of the chat's
// history, as far as it was read.
import { AttachmentReadError } from "../../backend/attachments";
import type { AttachmentEntry, AttachmentPageRead, Backend, ConversationMessage } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { messageKind } from "../conversation/messages/rules";
import { isGalleryItem, type MediaItem, slotOf, slotsOf } from "./rules";

/** Oldest first. */
export function windowItems(messages: readonly ConversationMessage[]): MediaItem[] {
  return messages.flatMap(({ timeline }) => {
    if (timeline.deleted || messageKind(timeline) !== "chat") return [];
    return slotsOf(timeline).flatMap((slot) => (slot.type === "item" && isGalleryItem(slot.item) ? [slot.item] : []));
  });
}

/** Newest first, as the history is read. An album can be in two pages. */
export function historyItem(entry: AttachmentEntry): MediaItem | null {
  if (entry.role !== "shared") return null;
  const slot = slotOf(entry, entry.attachment);
  return slot.type === "item" && slot.item.target && isGalleryItem(slot.item) ? slot.item : null;
}

function chronological(items: readonly MediaItem[]): MediaItem[] {
  const byMessage = new Map<string, MediaItem[]>();
  for (const item of items) byMessage.set(item.messageIdHex, [...(byMessage.get(item.messageIdHex) ?? []), item]);
  const index = ({ target }: MediaItem) => target?.attachmentIndex ?? 0;
  return [...byMessage.values()].reverse().flatMap((album) => album.sort((a, b) => index(a) - index(b)));
}

function lastIndex<T>(items: readonly T[], matches: (item: T) => boolean): number {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (matches(items[index] as T)) return index;
  }
  return -1;
}

/**
 * The history joins the window only where it reached it: a recent page is not next to an old message while those between
 * them are missing.
 */
export function joined(
  window: readonly MediaItem[],
  history: readonly MediaItem[],
  messages: ReadonlySet<string>,
  selectedId: string,
): MediaItem[] {
  const all = chronological(history);
  const outside = (item: MediaItem) => !messages.has(item.messageIdHex);
  const known = new Set(all.map(({ id }) => id));
  const sourced = window.filter(({ target }) => target !== null);
  const [first, last] = [sourced[0]?.id, sourced.at(-1)?.id];
  const start = first !== undefined && known.has(first) ? all.findIndex(({ id }) => id === first) : -1;
  const end = last !== undefined && known.has(last) ? lastIndex(all, ({ id }) => id === last) : -1;
  const selected = window.some(({ id }) => id === selectedId) ? -1 : all.findIndex(({ id }) => id === selectedId);
  if (selected >= 0 && !(start >= 0 && selected < start) && !(end >= 0 && selected > end)) {
    // The window moved away. Its own messages are not skipped over.
    const item = all[selected];
    if (item && outside(item)) {
      const before = lastIndex(all.slice(0, selected), (one) => !outside(one)) + 1;
      const after = all.findIndex((one, index) => index > selected && !outside(one));
      return all.slice(before, after < 0 ? undefined : after);
    }
  }
  const older = start < 0 ? [] : all.slice(0, start).filter(outside);
  const newer = end < 0 ? [] : all.slice(end + 1).filter(outside);
  // What is not sent yet comes after everything that is.
  const pending = window.findIndex(({ target }) => target === null);
  const sent = pending < 0 ? window : window.slice(0, pending);
  return [...older, ...sent, ...newer, ...window.slice(sent.length)];
}

export interface HistoryState {
  /** Newest first, as far as it was read. */
  items: readonly MediaItem[];
  /** How many places were looked at. */
  checked: number;
  hasMore: boolean;
  loading: boolean;
  /** The last read failed. */
  failed: boolean;
  /** There are newer ones than when the first page was read. */
  hasAdditions: boolean;
}

const initial: HistoryState = { items: [], checked: 0, hasMore: true, loading: false, failed: false, hasAdditions: false };
const pageSize = 100;
/** How many pages a refresh reads to get back to what was loaded. */
const maxRefreshPages = 20;

export type GalleryHistory = ReturnType<typeof createHistory>;

/** The chat's history, a page at a time. Nothing is downloaded. */
export function createHistory(backend: Backend, scopeId: string, groupIdHex: string) {
  let state = initial;
  let cursor: string | null = null;
  let version: string | null = null;
  /** Counts up when what was read no longer counts. */
  let generation = 0;
  const listeners = new Set<() => void>();
  const set = (change: Partial<HistoryState>) => {
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener();
  };

  const discard = () => {
    generation += 1;
    cursor = null;
    version = null;
    set(initial);
  };

  const read = async (from: string | null): Promise<Extract<AttachmentPageRead, { type: "page" }> | null> => {
    const page = await unwrap(backend.commands.attachmentHistoryPage(scopeId, groupIdHex, pageSize, from));
    if (page.type === "page") return page;
    if (page.type === "invalidLimit") throw new AttachmentReadError("stale");
    return null;
  };

  async function load() {
    if (state.loading || !state.hasMore) return;
    let ticket = generation;
    set({ loading: true, failed: false });
    try {
      let page = await read(cursor);
      if (ticket !== generation) return;
      if (!page) {
        // Once more, from the newest.
        discard();
        ticket = generation;
        set({ loading: true });
        page = await read(null);
        if (ticket !== generation) return;
        if (!page) throw new AttachmentReadError("stale");
      }
      version ??= page.version;
      cursor = page.nextCursor;
      set({
        loading: false,
        items: added(state.items, page.entries),
        checked: state.checked + page.entries.length,
        hasMore: page.nextCursor !== null,
      });
    } catch {
      if (ticket === generation) set({ loading: false, failed: true });
    }
  }

  /** From the newest to what is loaded, or to the end. */
  async function refresh() {
    if (state.loading || !state.hasAdditions) return;
    const ticket = generation;
    const before = { cursor, hasMore: state.hasMore };
    set({ loading: true, failed: false });
    try {
      let items: readonly MediaItem[] = [];
      let from: string | null = null;
      let newest: string | null = null;
      for (let hops = 0; hops < maxRefreshPages; hops += 1) {
        const page = await read(from);
        if (ticket !== generation) return;
        if (!page) throw new AttachmentReadError("stale");
        newest ??= page.version;
        items = added(items, page.entries);
        const fresh = new Set(items.map(({ id }) => id));
        const reached = state.items.length === 0 || state.items.some(({ id }) => fresh.has(id));
        from = page.nextCursor;
        if (!reached && from !== null) continue;
        // What was loaded goes on from here, with the cursor it had.
        const kept = reached ? state.items.filter(({ id }) => !fresh.has(id)) : [];
        version = newest;
        cursor = reached && state.items.length > 0 ? before.cursor : from;
        const hasMore = reached && state.items.length > 0 ? before.hasMore : from !== null;
        set({ loading: false, hasAdditions: false, items: [...items, ...kept], hasMore });
        return;
      }
      throw new AttachmentReadError("stale");
    } catch {
      if (ticket === generation) set({ loading: false, failed: true });
    }
  }

  /** Whether what was read still counts. What is gone, or may not be seen any more, is dropped. */
  async function validate() {
    if (version === null) return;
    const ticket = generation;
    const baseline = version;
    try {
      const { change } = await unwrap(backend.commands.attachmentHistoryVersion(scopeId, groupIdHex, baseline));
      if (ticket !== generation || version !== baseline) return;
      if (change === "restartRequired") discard();
      else if (change === "additions") set({ hasAdditions: true });
    } catch {
      // Nobody knows. It is not shown on until it is known.
      if (ticket === generation) {
        discard();
        set({ failed: true });
      }
    }
  }

  return {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    load,
    refresh,
    validate,
  };
}

function added(items: readonly MediaItem[], entries: readonly AttachmentEntry[]): MediaItem[] {
  const known = new Set(items.map(({ id }) => id));
  return [...items, ...entries.flatMap((entry) => historyItem(entry) ?? []).filter(({ id }) => !known.has(id))];
}
