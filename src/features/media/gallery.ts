// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise, in whitenoise-ios/whitenoise-ios/Conversation/: TranscriptAttachmentHistory.swift
// (TranscriptHistorySlot, TranscriptHistoryPages, TranscriptHistoryState, TranscriptAttachmentHistory)
// What the viewer pages through: the chat's pictures and films, which the core reads around the one shown
// (core/crates/domain/src/media/read/gallery.rs), and after them those of the window that are not sent yet.
import type { AttachmentEntry, Backend, ConversationMessage } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { isText } from "../conversation/messages/rules";
import { isGalleryItem, type MediaItem, slotOf, slotsOf } from "./rules";

/** Oldest first. */
export function windowItems(messages: readonly ConversationMessage[]): MediaItem[] {
  return messages.flatMap(({ timeline }) => {
    if (timeline.deleted || !isText(timeline.content)) return [];
    return slotsOf(timeline).flatMap((slot) => (slot.type === "item" && isGalleryItem(slot.item) ? [slot.item] : []));
  });
}

/** What is not sent yet: it comes after everything that is. */
export const pendingItems = (items: readonly MediaItem[]) => items.filter(({ target }) => target === null);

/** The message a read is around: one that is sent. */
export const aroundOf = (item: MediaItem | undefined) => (item?.target ? item.messageIdHex : null);

/** An attachment of the history as the viewer shows it: a picture or film of a delivered message, not a GIF. */
export function historyItem(entry: AttachmentEntry): MediaItem | null {
  const slot = slotOf(entry, entry.attachment);
  return slot.type === "item" && slot.item.target && isGalleryItem(slot.item) ? slot.item : null;
}

const itemOf = (entry: AttachmentEntry): MediaItem[] => {
  const item = historyItem(entry);
  return item ? [item] : [];
};

export interface HistoryState {
  /** Oldest first, as the core gave them; null until it answered. */
  items: readonly MediaItem[] | null;
  /** How many attachments were looked at. */
  checked: number;
  /** Where the older ones go on; null at the oldest. */
  older: string | null;
  loading: boolean;
  /** The last read failed. */
  failed: boolean;
}

const initial: HistoryState = { items: null, checked: 0, older: null, loading: false, failed: false };

export type GalleryHistory = ReturnType<typeof createHistory>;

/** The chat's pictures and films, read by the core. Nothing is downloaded. */
export function createHistory(backend: Backend, scopeId: string, groupIdHex: string) {
  let state = initial;
  let version: string | null = null;
  /** Counts up when what was read no longer counts. */
  let generation = 0;
  const listeners = new Set<() => void>();
  const set = (change: Partial<HistoryState>) => {
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener();
  };

  /** From the newest through the message `around`, and a page older, in place of what was read. */
  async function load(around: string | null) {
    generation += 1;
    const ticket = generation;
    set({ loading: true, failed: false });
    try {
      const read = await unwrap(backend.commands.mediaGallery(scopeId, groupIdHex, around, null));
      if (ticket !== generation) return;
      if (read.type === "stale") throw new Error("stale");
      version = read.version;
      set({ loading: false, items: read.entries.flatMap(itemOf), checked: read.checked, older: read.older });
    } catch {
      if (ticket === generation) set({ loading: false, failed: true });
    }
  }

  /** The page older than what was read. When that changed meanwhile, all again around `around`. */
  async function loadOlder(around: string | null) {
    const { items, older } = state;
    if (state.loading || items === null || older === null) return;
    const ticket = generation;
    set({ loading: true, failed: false });
    try {
      const read = await unwrap(backend.commands.mediaGallery(scopeId, groupIdHex, null, older));
      if (ticket !== generation) return;
      if (read.type === "stale") {
        await load(around);
        return;
      }
      const known = new Set(items.map(({ id }) => id));
      const added = read.entries.flatMap(itemOf).filter(({ id }) => !known.has(id));
      set({ loading: false, items: [...added, ...items], checked: state.checked + read.checked, older: read.older });
    } catch {
      if (ticket === generation) set({ loading: false, failed: true });
    }
  }

  /** Whether what was read still holds. When anything changed, all is read again around `around`. */
  async function validate(around: string | null) {
    if (version === null) return;
    const ticket = generation;
    const baseline = version;
    try {
      const { change } = await unwrap(backend.commands.attachmentHistoryVersion(scopeId, groupIdHex, baseline));
      if (ticket !== generation || version !== baseline) return;
      if (change !== "unchanged") await load(around);
    } catch {
      // Nobody knows. It is not shown on until it is known.
      if (ticket === generation) {
        generation += 1;
        version = null;
        set({ ...initial, failed: true });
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
    loadOlder,
    validate,
  };
}
