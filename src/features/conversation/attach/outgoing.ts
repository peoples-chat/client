// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ComposerModel.swift (submitMedia and
// settleRejectedSubmission: a failed media send stays as a failed bubble and is told)
// The messages of a scope on their way (#1080), texts and media: sent from the outbox in the back end
// (core/crates/domain/src/media/write/outbox.rs), in each chat's order of sends. Their rows are the window's
// (conversation/outgoing.rs); what is kept here is which failed, to tell, and what a retry or a discard names.
import type { Backend, OutgoingMedia } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { newToken } from "../composer/model";

/** A message on its way. */
export type Outgoing = OutgoingMedia;

const none: readonly Outgoing[] = [];

/** `accountIdHex`: the scope's account, whose changes are followed; null for whichever the scope's are. */
export function createOutgoing(backend: Backend, scopeId: string, accountIdHex: string | null) {
  const { commands } = backend;
  const byGroup = new Map<string, readonly Outgoing[]>();
  /** Read, or being read: the chats whose messages are known here. */
  const known = new Set<string>();
  const listeners = new Set<() => void>();
  const failureListeners = new Set<(failed: Outgoing) => void>();
  /** What each chat's last read asked; an older answer is not taken. */
  const reads = new Map<string, number>();

  function changed() {
    for (const listener of [...listeners]) listener();
  }

  function setGroup(groupIdHex: string, list: readonly Outgoing[]) {
    if (list.length === 0) byGroup.delete(groupIdHex);
    else byGroup.set(groupIdHex, list);
    changed();
  }

  const find = (id: string) => {
    for (const [groupIdHex, list] of byGroup) {
      const found = list.find((item) => item.id === id);
      if (found) return { groupIdHex, found };
    }
    return undefined;
  };

  /**
   * The back end's message. A message that failed is told: one that was sending, or one that is new in a chat that was read
   * before (it can fail before it is read as sending). What had failed when its chat was first read is not.
   */
  function merged(previous: Outgoing | undefined, next: OutgoingMedia, isNew: boolean): Outgoing {
    if ((previous?.state.type === "sending" || (previous === undefined && isNew)) && next.state.type === "failed") {
      const failed = { ...previous, ...next };
      queueMicrotask(() => {
        for (const listener of [...failureListeners]) listener(failed);
      });
    }
    return next;
  }

  async function read(groupIdHex: string) {
    const readBefore = known.has(groupIdHex);
    known.add(groupIdHex);
    const asked = (reads.get(groupIdHex) ?? 0) + 1;
    reads.set(groupIdHex, asked);
    let answer: OutgoingMedia[];
    try {
      answer = await unwrap(commands.outgoingMedia(scopeId, groupIdHex));
    } catch {
      return;
    }
    if (reads.get(groupIdHex) !== asked) return;
    const before = byGroup.get(groupIdHex) ?? none;
    setGroup(groupIdHex, answer.map((next) => merged(before.find(({ id }) => id === next.id), next, readBefore)));
  }

  /** The back end's answer about one. */
  function answered(outgoing: OutgoingMedia) {
    const before = byGroup.get(outgoing.groupIdHex) ?? none;
    const previous = before.find(({ id }) => id === outgoing.id);
    const next = merged(previous, outgoing, true);
    setGroup(outgoing.groupIdHex, previous ? before.map((item) => (item.id === outgoing.id ? next : item)) : [...before, next]);
  }

  void backend
    .listen("outgoingMediaChanged", ({ accountIdHex: account, groupIdHex }) => {
      if (accountIdHex === null || account.toLowerCase() === accountIdHex.toLowerCase()) void read(groupIdHex);
    })
    .catch(() => undefined);

  return {
    /** The chat's messages on their way, in the order they were sent; the same array until one changes. */
    list: (groupIdHex: string): readonly Outgoing[] => byGroup.get(groupIdHex) ?? none,
    /** The chat's message of that name, if it is known here. */
    item: (id: string): Outgoing | undefined => find(id)?.found,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Reads the chat's messages, once; the back end's events keep them up to date. */
    follow(groupIdHex: string) {
      if (!known.has(groupIdHex)) void read(groupIdHex);
    },
    /** Runs `listener` for each message that failed while this was there. */
    onFailed(listener: (failed: Outgoing) => void) {
      failureListeners.add(listener);
      return () => {
        failureListeners.delete(listener);
      };
    },

    /** Sends a failed message again from its kept files. */
    async retry(id: string): Promise<void> {
      const place = find(id);
      if (place?.found.state.type !== "failed") return;
      const answer = await unwrap(commands.retryOutgoingMedia(scopeId, id, newToken()));
      if (answer) answered(answer);
      else await read(place.groupIdHex);
    },
    /** Removes a failed message and its kept files. */
    async discard(id: string): Promise<void> {
      const place = find(id);
      if (place?.found.state.type !== "failed") return;
      await unwrap(commands.discardOutgoingMedia(scopeId, id));
      await read(place.groupIdHex);
    },
  };
}

export type OutgoingStore = ReturnType<typeof createOutgoing>;

const stores = new WeakMap<Backend, { scopeId: string; store: OutgoingStore }>();

/** The scope's messages on their way; the same store each time, so that nothing on its way is forgotten. */
export function outgoingOf(backend: Backend, scopeId: string, accountIdHex: string): OutgoingStore {
  const known = stores.get(backend);
  if (known?.scopeId === scopeId) return known.store;
  const store = createOutgoing(backend, scopeId, accountIdHex);
  stores.set(backend, { scopeId, store });
  return store;
}

const outgoingPrefix = "outgoing:";
/** The message on its way a row stands for, if it is one. */
export const outgoingIdOf = (messageIdHex: string) =>
  messageIdHex.startsWith(outgoingPrefix) ? messageIdHex.slice(outgoingPrefix.length) : null;
