// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationReadMarker.swift
// Tells MDK how far the reader got: the newest message seen, once for each burst of scrolling. Marking a message marks all
// before it, so only the newest one counts, and what was marked never moves back.
import type { Backend, ConversationMessage } from "../../../backend/backend";
import { answeredError } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import type { ConversationState } from "../../../backend/conversation";
import { asRuntimeError } from "../../../runtime/runtimeError";
import { compareKeys, groupSystemKind, type OrderKey, orderKey } from "../timeline/downArrow";

export const coalescingDelay = 100;
/** A message just sent has no row to mark for a moment, and nothing else would try again. */
export const maxFailedAttempts = 5;

const chatKind = 9;
const pollKind = 1068;
const threadKind = 1111;

interface Watermark {
  messageIdHex: string;
  key: OrderKey;
}

/** What MDK saved as read, while it is not among the loaded messages: nothing says where it is. */
interface UnplacedMarker {
  messageIdHex: string;
  unreadCount: number;
  firstUnreadMessageIdHex: string | null;
  hasMoreAfter: boolean;
}

/** An own message that was not delivered has no place in the order yet. */
const isUndelivered = ([rank]: OrderKey) => rank === 2;

/** Chat messages, polls, thread messages with a parent, and what the group system says. Not what is deleted. */
export function canBeMarked({ timeline }: ConversationMessage): boolean {
  if (timeline.deleted || isUndelivered(orderKey(timeline))) return false;
  if (timeline.kind === threadKind) return timeline.thread !== null;
  return [chatKind, pollKind, groupSystemKind].includes(timeline.kind);
}

/** The newest of the messages that can be marked. */
export function newestCandidate(messages: readonly ConversationMessage[]): Watermark | null {
  let newest: Watermark | null = null;
  for (const message of messages) {
    if (!canBeMarked(message)) continue;
    const key = orderKey(message.timeline);
    if (!newest || compareKeys(key, newest.key) > 0) newest = { messageIdHex: message.timeline.messageIdHex, key };
  }
  return newest;
}

const later = (a: Watermark | null, b: Watermark | null) => (!a || (b && compareKeys(b.key, a.key) > 0) ? b : a);

export function createReadMarker({ backend, scopeId, groupIdHex }: { backend: Backend; scopeId: string; groupIdHex: string }) {
  let window: ConversationState | null = null;
  let visible: readonly string[] = [];
  let active = true;
  let stopped = false;
  let keys = new Map<string, OrderKey>();
  let pending: Watermark | null = null;
  let flushed: Watermark | null = null;
  let inFlight: Watermark | null = null;
  let unplaced: UnplacedMarker | null = null;
  let attempts = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unavailable = false;

  /** Epochs settle late: the place now, when the message is loaded. */
  const refreshed = (mark: Watermark | null): Watermark | null => {
    const key = mark && keys.get(mark.messageIdHex);
    return mark && key && !isUndelivered(key) ? { ...mark, key } : mark;
  };

  /** What MDK says is read, also by another device. It only moves the floor up. */
  function seed({ readState, hasMoreAfter }: ConversationState) {
    const id = readState.lastReadMessageIdHex;
    if (!id) return;
    const key = keys.get(id);
    if (key && !isUndelivered(key)) {
      flushed = later(refreshed(flushed), { messageIdHex: id, key });
      unplaced = null;
    } else if (flushed?.messageIdHex === id) {
      unplaced = null;
    } else {
      const { unreadCount, firstUnreadMessageIdHex } = readState;
      unplaced = { messageIdHex: id, unreadCount, firstUnreadMessageIdHex, hasMoreAfter };
    }
  }

  /** Whether a message is surely after what MDK has saved. When nothing says so, nothing is marked. */
  function isAfterUnplaced(key: OrderKey): boolean {
    if (!unplaced) return true;
    const firstUnread = unplaced.firstUnreadMessageIdHex === null ? undefined : keys.get(unplaced.firstUnreadMessageIdHex);
    if (firstUnread && !isUndelivered(firstUnread)) return compareKeys(key, firstUnread) >= 0;
    // All that is loaded at the end is after the first unread message.
    return !unplaced.hasMoreAfter && unplaced.unreadCount > 0 && unplaced.firstUnreadMessageIdHex !== null;
  }

  const isNew = (mark: Watermark) => {
    const floors = [refreshed(flushed), refreshed(inFlight)];
    return isAfterUnplaced(mark.key) && floors.every((floor) => !floor || compareKeys(mark.key, floor.key) > 0);
  };

  function advance() {
    if (stopped || !active || !window) return;
    const shown = new Set(visible);
    const candidate = newestCandidate(window.messages.filter(({ timeline }) => shown.has(timeline.messageIdHex)));
    if (!candidate || !isNew(candidate)) return;
    const before = refreshed(pending);
    if (before && compareKeys(candidate.key, before.key) <= 0) return;
    pending = candidate;
    attempts = 0;
    schedule();
  }

  function schedule() {
    if (stopped || !active || unavailable || timer !== undefined || inFlight || !pending) return;
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, coalescingDelay);
  }

  async function flush() {
    const mark = refreshed(pending);
    pending = null;
    if (!mark || !isNew(mark)) return;
    inFlight = mark;
    try {
      await unwrap(backend.commands.markTimelineMessageRead(scopeId, groupIdHex, mark.messageIdHex));
      flushed = later(refreshed(flushed), refreshed(mark));
      attempts = 0;
    } catch (error) {
      const answer = asRuntimeError(answeredError(error));
      if (answer?.code === "runtimeUnavailable") {
        // It waits for the runtime instead of asking again and again.
        unavailable = true;
        pending = later(mark, pending);
      } else {
        attempts += 1;
        // A newer one is tried next anyway.
        if (attempts < maxFailedAttempts) pending = later(mark, pending);
        else attempts = 0;
      }
    } finally {
      inFlight = null;
    }
    schedule();
  }

  return {
    /** What the conversation shows now. */
    update(next: ConversationState | null) {
      if (!next || next === window) return;
      window = next;
      for (const { timeline } of next.messages) keys.set(timeline.messageIdHex, orderKey(timeline));
      // What left the window has no place any more: only what is kept for a mark has.
      const loaded = new Set(next.messages.map(({ timeline }) => timeline.messageIdHex));
      keys = new Map([...keys].filter(([id]) => loaded.has(id)));
      seed(next);
      advance();
    },
    /** The messages on the screen. */
    setVisible(ids: readonly string[]) {
      visible = ids;
      advance();
    },
    /** Whether the reader can see the screen. What was seen before stays to be marked. */
    setActive(value: boolean) {
      active = value;
      if (!value) {
        clearTimeout(timer);
        timer = undefined;
        return;
      }
      advance();
      schedule();
    },
    /** The runtime runs again. */
    resume() {
      unavailable = false;
      schedule();
    },
    /** The screen is gone. Marks what was seen at once. */
    stop() {
      clearTimeout(timer);
      timer = undefined;
      if (active && !unavailable && !inFlight) void flush();
      stopped = true;
    },
    start() {
      stopped = false;
      advance();
    },
  };
}

export type ReadMarker = ReturnType<typeof createReadMarker>;
