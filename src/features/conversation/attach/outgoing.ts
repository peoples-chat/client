// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ComposerModel.swift (stage: the bubble is parked at
// the Send tap; submitMedia and settleRejectedSubmission: a failed media send stays as a failed bubble and is told) and
// MediaFileUpload.swift (MediaUploadProgressStore: progress four times a second)
// The media messages of a scope on their way (#1080): sent from the outbox in the back end (core/crates/domain/src/media/write/outbox.rs),
// shown in their chat until MDK's row is there, also while another chat is open.
import type { Backend, OutgoingAttachment, OutgoingMedia } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { PROGRESS_POLL_MS } from "../../../backend/uploads";
import { newToken } from "../composer/model";
import { nextOrder } from "../composer/optimistic";

/** A message on its way, as the conversation shows it. */
export interface Outgoing extends OutgoingMedia {
  /** Milliseconds, for its place among the chat's other messages on their way. */
  order: number;
  /** 0 to 1 while it is uploaded, when it is known. */
  progress: number | null;
  /** The text as it was typed, where this device sent it. */
  shown?: string;
  /** Begun here, and the back end does not have it yet: its copies are still being made. */
  handingOver: boolean;
}

/** What `begin` takes: the message as it is at the Send tap, before the back end has it. */
export interface Beginning {
  id: string;
  groupIdHex: string;
  clientToken: string;
  /** With the keys of who is mentioned, as it is sent. */
  text: string;
  /** As it was typed. */
  shown: string;
  replyToMessageIdHex: string | null;
  attachments: OutgoingAttachment[];
}

const none: readonly Outgoing[] = [];

const sameMessage = (a: OutgoingMedia, b: OutgoingMedia) =>
  a.id === b.id && a.clientToken === b.clientToken && a.state.type === b.state.type && a.attachments.length === b.attachments.length;

export function createOutgoing(backend: Backend, scopeId: string, accountIdHex: string) {
  const { commands } = backend;
  const byGroup = new Map<string, readonly Outgoing[]>();
  /** Read, or being read: the chats whose messages are known here. */
  const known = new Set<string>();
  const listeners = new Set<() => void>();
  const failureListeners = new Set<(failed: Outgoing) => void>();
  let polling: ReturnType<typeof setInterval> | undefined;
  /** What each chat's last read asked; an older answer is not taken. */
  const reads = new Map<string, number>();

  function changed() {
    for (const listener of [...listeners]) listener();
    const sending = [...byGroup.values()].some((list) => list.some(({ state }) => state.type === "sending"));
    if (sending && polling === undefined) polling = setInterval(() => void poll(), PROGRESS_POLL_MS);
    if (!sending && polling !== undefined) {
      clearInterval(polling);
      polling = undefined;
    }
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

  function change(id: string, update: (item: Outgoing) => Outgoing) {
    const place = find(id);
    if (!place) return;
    const list = byGroup.get(place.groupIdHex) ?? none;
    setGroup(
      place.groupIdHex,
      list.map((item) => (item.id === id ? update(item) : item)),
    );
  }

  /** The back end's message with what is known here of it. A message that failed is told. */
  function merged(previous: Outgoing | undefined, next: OutgoingMedia): Outgoing {
    if (previous?.state.type === "sending" && next.state.type === "failed") {
      const failed = { ...previous, ...next, progress: null };
      queueMicrotask(() => {
        for (const listener of [...failureListeners]) listener(failed);
      });
    }
    if (previous && sameMessage(previous, next)) {
      return {
        ...previous,
        state: next.state,
        progress: next.state.type === "sending" ? previous.progress : null,
        handingOver: false,
      };
    }
    return {
      ...next,
      handingOver: false,
      shown: previous?.shown,
      order: previous?.order ?? next.sentAt * 1000,
      progress: next.state.type === "sending" ? (previous?.progress ?? null) : null,
    };
  }

  async function read(groupIdHex: string) {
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
    const answered = new Set(answer.map(({ id }) => id));
    // Those the back end does not have yet: begun here, and on their way to it.
    const begun = before.filter((item) => !answered.has(item.id) && item.handingOver);
    const list = [...answer.map((next) => merged(before.find(({ id }) => id === next.id), next)), ...begun];
    setGroup(
      groupIdHex,
      list.sort((a, b) => a.order - b.order),
    );
  }

  async function poll() {
    const sending = [...byGroup.values()].flat().filter(({ state, handingOver }) => state.type === "sending" && !handingOver);
    for (const item of sending) {
      try {
        const progress = await unwrap(commands.draftTransferProgress(scopeId, item.id));
        if (progress?.fraction != null && progress.fraction !== item.progress) {
          change(item.id, (current) => ({ ...current, progress: progress.fraction }));
        }
      } catch {
        // Asked again in a moment.
      }
    }
  }

  void backend
    .listen("outgoingMediaChanged", ({ accountIdHex: account, groupIdHex }) => {
      if (account.toLowerCase() === accountIdHex.toLowerCase()) void read(groupIdHex);
    })
    .catch(() => undefined);

  return {
    /** The chat's messages on their way, in the order they were sent; the same array until one changes. */
    list: (groupIdHex: string): readonly Outgoing[] => byGroup.get(groupIdHex) ?? none,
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

    /** The message is in its chat at once, as sending. */
    begin(beginning: Beginning) {
      const order = nextOrder();
      const item: Outgoing = {
        ...beginning,
        sentAt: Math.floor(Date.now() / 1000),
        state: { type: "sending" },
        order,
        progress: null,
        handingOver: true,
      };
      setGroup(beginning.groupIdHex, [...(byGroup.get(beginning.groupIdHex) ?? none), item]);
    },
    /** The back end has it now. */
    answered(outgoing: OutgoingMedia) {
      const before = byGroup.get(outgoing.groupIdHex) ?? none;
      const previous = before.find(({ id }) => id === outgoing.id);
      const next = merged(previous, outgoing);
      setGroup(outgoing.groupIdHex, previous ? before.map((item) => (item.id === outgoing.id ? next : item)) : [...before, next]);
    },
    /** The back end did not take it: it is in the composer again. */
    abandon(id: string) {
      const place = find(id);
      if (place) setGroup(place.groupIdHex, (byGroup.get(place.groupIdHex) ?? none).filter((item) => item.id !== id));
    },

    /** Settles once none of these is being sent any more, however it ended. */
    whenSettled(ids: readonly string[]): Promise<void> {
      const waiting = () => ids.some((id) => find(id)?.found.state.type === "sending");
      if (!waiting()) return Promise.resolve();
      return new Promise((resolve) => {
        const stop = this.subscribe(() => {
          if (waiting()) return;
          stop();
          resolve();
        });
      });
    },

    /** Sends a failed message again from its kept files. */
    async retry(id: string): Promise<void> {
      const place = find(id);
      if (place?.found.state.type !== "failed") return;
      const answer = await unwrap(commands.retryOutgoingMedia(scopeId, id, newToken()));
      if (answer) this.answered(answer);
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
/** The row of a message on its way. */
export const outgoingRowId = (id: string) => outgoingPrefix + id;
/** The message on its way a row stands for, if it is one. */
export const outgoingIdOf = (messageIdHex: string) =>
  messageIdHex.startsWith(outgoingPrefix) ? messageIdHex.slice(outgoingPrefix.length) : null;
