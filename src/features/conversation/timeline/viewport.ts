// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/TranscriptTableView.swift (the reader stays put),
// whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (the timeline's scrolling, paging and jumps) and
// whitenoise-ios/whitenoise-ios/Chats/ChatListViewport.swift (restoring around a message that left)
// The scroll position of a timeline: where it opens, what holds it still, and what follows from where it is.
import { isConversationTail, movedAwayState, pinnedThreshold, showsScrollDown, suppressesUnreadDivider } from "./bottom";
import { anchorMessage, type ConversationWindow } from "./conversationWindow";
import { type HeadingPosition, headingPosition, type PinnedDate, pinnedDate } from "./datePinning";
import type { DayHeadings } from "./days";
import {
  destinationOf,
  hasPassed,
  isOnScreenOrAhead,
  isPassed,
  keyRange,
  type OrderKey,
  orderKey,
  placementOf,
  type Stop,
} from "./downArrow";
import { createPagingEdge, isWithinReach } from "./paging";

/** The height of the spinner's row at an end. timeline.css has the same. */
export const edgeHeight = 28;
/** The room left above a message that is put at the top: for the pinned date, unless it brings its own. */
const topInset = 8;
const pinnedInset = 38;
/** The reader scrolls until nothing moved for this long, in milliseconds. */
const idleAfter = 140;

type Target = { type: "bottom" } | { type: "top"; id: string } | { type: "center"; id: string };

/** Where the reader is: the messages on the screen, from the top, and whether they follow the end. */
export interface Place {
  rows: { id: string; offset: number }[];
  atBottom: boolean;
}

export interface TimelineView {
  showsScrollDown: boolean;
  suppressesDivider: boolean;
}

export interface TimelineViewportEvents {
  /** The message a quote or a link led to is gone. */
  onUnavailable(): void;
  onJumpFailed(error: unknown): void;
  /** The messages on the screen, once the opening position is reached, and whether the end is among them. */
  onVisible?(messageIds: string[], isTail: boolean): void;
}

function createStore<Value>(initial: Value, same: (a: Value, b: Value) => boolean) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: Value) {
      if (same(value, next)) return;
      value = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function createTimelineViewport(conversation: ConversationWindow, events: TimelineViewportEvents) {
  const view = createStore<TimelineView>(
    { showsScrollDown: false, suppressesDivider: false },
    (a, b) => a.showsScrollDown === b.showsScrollDown && a.suppressesDivider === b.suppressesDivider,
  );
  const pinned = createStore<PinnedDate | null>(
    null,
    (a, b) => a?.headingId === b?.headingId && a?.offset === b?.offset,
  );

  let scroller: HTMLElement | null = null;
  let days: DayHeadings | null = null;
  let settled = false;
  /** Kept until the reader scrolls, so that rows which find their height late do not move what they asked for. */
  let held: Target | null = null;
  let place: Place | null = null;
  let order: string[] = [];
  /** What the scroll position is without the reader. */
  let expectedTop = 0;
  let atBottom = true;
  let movedAway = false;
  let userScrolling = false;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let visible: string[] = [];
  let reported = "";

  const edges = {
    older: { approach: createPagingEdge(), end: createPagingEdge(), near: false, shown: false, enabled: false },
    newer: { approach: createPagingEdge(), end: createPagingEdge(), near: false, shown: false, enabled: false },
  };
  let seenRetry = conversation.state().pagingRetry;
  /** Jumps on their way. A page would move what they aim at. */
  let navigations = 0;
  let generation = 0;

  let replyOrigin: { messageIdHex: string; key: OrderKey | null } | null = null;
  let firstUnreadKey: OrderKey | null = null;
  let passedFirstUnread = false;
  let sawFirstUnread = false;

  const messages = () => conversation.state().window?.messages ?? [];
  const isPaging = () => {
    const { loadingOlder, loadingNewer, awaitingPage } = conversation.state();
    return loadingOlder || loadingNewer || awaitingPage;
  };
  const rows = () => [...(scroller?.querySelectorAll<HTMLElement>("[data-message-id]") ?? [])];
  const rowOf = (id: string) => rows().find((row) => row.dataset.messageId === id);
  const distanceToBottom = (of: HTMLElement) => Math.max(0, of.scrollHeight - of.scrollTop - of.clientHeight);

  function scrollTo(top: number) {
    if (!scroller) return;
    scroller.scrollTop = top;
    expectedTop = scroller.scrollTop;
  }

  function perform(target: Target): boolean {
    if (!scroller) return false;
    if (target.type === "bottom") {
      scrollTo(scroller.scrollHeight);
      return true;
    }
    const row = rowOf(target.id);
    if (!row) return false;
    const frame = scroller.getBoundingClientRect();
    // At the top goes all that stands over the message: the date and the divider.
    const { top, height } = (target.type === "top" ? (row.parentElement ?? row) : row).getBoundingClientRect();
    const centred = (scroller.clientHeight - height) / 2;
    const ownDate = row.parentElement?.querySelector("[data-heading-id]");
    const inset = target.type === "top" ? (ownDate ? topInset : pinnedInset) : Math.max(topInset, centred);
    scrollTo(scroller.scrollTop + top - frame.top - inset);
    return true;
  }

  function capture(): Place | null {
    if (!scroller) return null;
    const frame = scroller.getBoundingClientRect();
    const shown: Place["rows"] = [];
    for (const row of rows()) {
      const { top, bottom } = row.getBoundingClientRect();
      if (bottom > frame.top && top < frame.bottom && row.dataset.messageId) {
        shown.push({ id: row.dataset.messageId, offset: top - frame.top });
      }
    }
    return { rows: shown, atBottom: distanceToBottom(scroller) <= pinnedThreshold };
  }

  /** Puts the reader back after rows came, went or changed their height. */
  function restore(before: Place | null) {
    if (!scroller) return;
    const follows = !movedAway && !userScrolling && !conversation.state().window?.hasMoreAfter;
    if (before?.atBottom && follows) {
      scrollTo(scroller.scrollHeight);
      return;
    }
    if (held) {
      if (perform(held)) return;
      held = null;
    }
    if (!before) return;
    const kept = before.rows.map(({ id, offset }) => ({ row: rowOf(id), offset })).find(({ row }) => row);
    const window = conversation.state().window;
    const anchor = window && anchorMessage(window);
    // All of them left: the window says which one is nearest.
    const row = kept?.row ?? (anchor ? rowOf(anchor) : undefined);
    const offset = kept?.offset ?? before.rows[0]?.offset;
    if (!row || offset === undefined) return;
    const moved = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - offset;
    if (moved !== 0) scrollTo(scroller.scrollTop + moved);
    else expectedTop = scroller.scrollTop;
  }

  function openingPosition() {
    const { openedAt, openingTargetUnavailable } = conversation.state();
    const opensAtMessage = openedAt?.kind === "firstUnread" || openedAt?.kind === "message";
    const id = opensAtMessage && !openingTargetUnavailable ? openedAt.messageIdHex : null;
    held = id !== null && rowOf(id) ? { type: "top", id } : { type: "bottom" };
    movedAway = held.type !== "bottom";
    atBottom = !movedAway;
    perform(held);
    settled = true;
    order = messages().map(({ timeline }) => timeline.messageIdHex);
    readVisible();
    const { firstUnread } = conversation.state();
    view.set({
      ...view.get(),
      suppressesDivider: suppressesUnreadDivider({ firstUnread, visible, openedAtUnread: openedAt?.kind === "firstUnread" }),
    });
    noteFirstUnread(stops().firstUnread);
    if (openingTargetUnavailable) events.onUnavailable();
  }

  function readVisible() {
    place = capture();
    visible = place?.rows.map(({ id }) => id) ?? [];
  }

  /** What follows from where the timeline is now. */
  function measure() {
    if (!scroller || !settled) return;
    readVisible();
    const distance = distanceToBottom(scroller);
    const hasMoreAfter = conversation.state().window?.hasMoreAfter ?? false;
    const isTail = isConversationTail({ distanceToBottom: distance, hasMoreAfter, isPaging: isPaging() });
    atBottom = isTail;
    movedAway = movedAwayState({ previous: movedAway, isTail, isUserScrolling: userScrolling, hasMoreAfter });
    view.set({ ...view.get(), showsScrollDown: showsScrollDown({ movedAway, hasMoreAfter, isAtBottom: atBottom }) });
    pinDate();
    const report = `${isTail} ${visible.join(" ")}`;
    if (report !== reported) {
      reported = report;
      events.onVisible?.(visible, isTail);
    }
    if (isTail && !userScrolling && navigations === 0) conversation.reportViewport(true, visible[0] ?? null);
    updateEdges(scroller.scrollTop, distance, scroller.clientHeight);
  }

  function pinDate() {
    if (!scroller || !days) return;
    const frame = scroller.getBoundingClientRect();
    const positions = new Map<string, HeadingPosition>();
    const ids = days.headings.map(({ id }) => id);
    for (const heading of scroller.querySelectorAll<HTMLElement>("[data-heading-id]")) {
      const id = heading.dataset.headingId;
      if (!id) continue;
      const { top, height } = heading.getBoundingClientRect();
      const position = headingPosition(top - frame.top, height, frame.height, id === ids[0]);
      positions.set(id, position);
      heading.toggleAttribute("data-passed", position.type === "passed");
    }
    const { byMessage, headingOf } = days;
    const top = visible[0];
    pinned.set(pinnedDate(ids, positions, (top && headingOf.get(top)?.id) || null, (id) => byMessage.get(id)?.day));
  }

  function updateEdges(distanceToTop: number, distance: number, height: number) {
    const { window, loadingOlder, loadingNewer, awaitingPage, pagingRetry } = conversation.state();
    const retries = pagingRetry !== seenRetry;
    seenRetry = pagingRetry;
    const free = window !== null && !awaitingPage && navigations === 0;
    const ends = [
      { edge: edges.older, direction: "older", more: window?.hasMoreBefore, loading: loadingOlder, from: distanceToTop },
      { edge: edges.newer, direction: "newer", more: window?.hasMoreAfter, loading: loadingNewer, from: distance },
    ] as const;
    for (const { edge, direction, more = false, loading, from } of ends) {
      const enabled = free && more && !loading;
      const near = isWithinReach(from, height);
      const shown = height > 0 && from < edgeHeight && (more || loading);
      let asks = false;
      if (near !== edge.near) asks = edge.approach.visibilityChanged(near, enabled) || asks;
      if (shown !== edge.shown) asks = edge.end.visibilityChanged(shown, enabled) || asks;
      if (enabled !== edge.enabled) {
        asks = edge.approach.enablementChanged(enabled) || asks;
        asks = edge.end.enablementChanged(enabled) || asks;
      }
      if (retries) {
        asks = edge.approach.retryRequested(enabled) || asks;
        asks = edge.end.retryRequested(enabled) || asks;
      }
      Object.assign(edge, { near, shown, enabled });
      if (asks) requestPage(direction);
    }
  }

  function requestPage(direction: "older" | "newer") {
    // MDK keeps the window around the message the reader sees, also when it is full.
    const id = visible[0] ?? null;
    void (direction === "older" ? conversation.loadOlder(id) : conversation.loadNewer(id));
  }

  function stops(): { replyOrigin: Stop | null; firstUnread: Stop | null } {
    const { window, firstUnread: unread } = conversation.state();
    const firstUnread = passedFirstUnread || view.get().suppressesDivider ? null : unread;
    if (!window || (!replyOrigin && firstUnread === null)) return { replyOrigin: null, firstUnread: null };
    const ids = window.messages.map(({ timeline }) => timeline.messageIdHex);
    const places = visible.map((id) => ids.indexOf(id)).filter((index) => index >= 0);
    const shown = places.length > 0 ? { first: Math.min(...places), last: Math.max(...places) } : null;
    const loaded = keyRange(window.messages.map(({ timeline }) => orderKey(timeline)));
    firstUnreadKey = keyOf(firstUnread) ?? firstUnreadKey;
    const stop = (id: string | null, key: OrderKey | null): Stop | null => {
      if (id === null) return null;
      const index = ids.indexOf(id);
      const placement = placementOf({
        index: index < 0 ? null : index,
        visible: shown,
        key,
        loaded,
        hasMoreAfter: window.hasMoreAfter,
      });
      return { messageIdHex: id, placement };
    };
    return {
      replyOrigin: stop(replyOrigin?.messageIdHex ?? null, replyOrigin?.key ?? null),
      firstUnread: stop(firstUnread, firstUnreadKey),
    };
  }

  function keyOf(id: string | null): OrderKey | null {
    const message = messages().find(({ timeline }) => timeline.messageIdHex === id);
    return message ? orderKey(message.timeline) : null;
  }

  function noteFirstUnread(stop: Stop | null) {
    if (stop && isOnScreenOrAhead(stop.placement)) sawFirstUnread = true;
  }

  /** Only the reader's own scrolling passes a stop. */
  function retirePassedStops() {
    if (!settled) return;
    const { replyOrigin: origin, firstUnread } = stops();
    if (origin && isPassed(origin.placement)) replyOrigin = null;
    if (firstUnread && hasPassed(firstUnread.placement, sawFirstUnread)) passedFirstUnread = true;
    noteFirstUnread(firstUnread);
  }

  /** Whether the timeline is somewhere else than it was put: the reader scrolled. */
  function noteReaderScroll(): boolean {
    if (!scroller || !settled || Math.abs(scroller.scrollTop - expectedTop) < 0.5) return false;
    // The content became shorter than where it was, as when a font comes, and the browser moved it to its new end.
    const end = scroller.scrollHeight - scroller.clientHeight;
    if (expectedTop > end && Math.abs(scroller.scrollTop - end) < 0.5) {
      expectedTop = scroller.scrollTop;
      return false;
    }
    expectedTop = scroller.scrollTop;
    held = null;
    userScrolling = true;
    clearTimeout(idle);
    idle = setTimeout(onIdle, idleAfter);
    return true;
  }

  function onScroll() {
    // A rendering can have noted it before the event came.
    const reader = noteReaderScroll() || userScrolling;
    measure();
    if (reader) retirePassedStops();
  }

  function onIdle() {
    userScrolling = false;
    measure();
    retirePassedStops();
    if (scroller && settled && navigations === 0) conversation.reportViewport(atBottom, visible[0] ?? null);
  }

  /** The reader wants the message in the middle, or, at the divider, at the top. */
  function land(target: Target) {
    held = target;
    movedAway = target.type !== "bottom";
    perform(target);
  }

  async function show(id: string, at: "center" | "top" = "center"): Promise<boolean> {
    generation += 1;
    const own = generation;
    navigations += 1;
    try {
      // A message the window has is landed on at once; the core is told, and drops what waited for the place before.
      if (conversation.holds(id)) void conversation.jumpTo(id);
      else {
        const outcome = await conversation.jumpTo(id);
        if (own !== generation || outcome.type === "superseded") return true;
        if (outcome.type === "failed") {
          events.onJumpFailed(outcome.error);
          return false;
        }
        if (outcome.type === "notFound") {
          events.onUnavailable();
          return false;
        }
        await rendered(id);
        if (own !== generation) return true;
      }
      land({ type: at, id });
      return true;
    } finally {
      navigations -= 1;
      measure();
    }
  }

  /** The window has the message; its row comes with the next rendering. */
  async function rendered(id: string) {
    for (let frame = 0; frame < 10 && !rowOf(id); frame += 1) {
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
  }

  async function showLatest() {
    generation += 1;
    const own = generation;
    movedAway = false;
    atBottom = true;
    // Whatever the reader scrolled is over: a row that comes after the landing, as a message just sent, is followed too.
    userScrolling = false;
    clearTimeout(idle);
    view.set({ ...view.get(), showsScrollDown: false });
    navigations += 1;
    try {
      await conversation.followLatest();
      const last = messages().at(-1)?.timeline.messageIdHex;
      if (last !== undefined) await rendered(last);
      if (own !== generation) return;
      land({ type: "bottom" });
    } finally {
      navigations -= 1;
      measure();
    }
  }

  return {
    view,
    pinned,
    /** Where the reader is, before a rendering changes the rows. */
    capture(): Place | null {
      noteReaderScroll();
      return capture();
    },

    attach(element: HTMLElement, content: HTMLElement) {
      scroller = element;
      element.addEventListener("scroll", onScroll, { passive: true });
      const sizes =
        typeof ResizeObserver === "undefined"
          ? null
          : new ResizeObserver(() => {
              if (!settled) return;
              restore(place);
              measure();
            });
      sizes?.observe(element);
      sizes?.observe(content);
      return () => {
        element.removeEventListener("scroll", onScroll);
        sizes?.disconnect();
        clearTimeout(idle);
        userScrolling = false;
        scroller = null;
        // What is shown next finds its place anew.
        settled = false;
        place = null;
      };
    },

    /** After the rows were rendered: `before` is where the reader was. */
    committed(before: Place | null, headings: DayHeadings) {
      days = headings;
      if (!scroller || messages().length === 0) return;
      if (!settled) {
        openingPosition();
        measure();
        return;
      }
      const ids = messages().map(({ timeline }) => timeline.messageIdHex);
      const sameRows = ids.length === order.length && ids.every((id, index) => id === order[index]);
      order = ids;
      if (!sameRows) {
        // A held end covers rows that settle, not rows that come.
        if (held?.type === "bottom") held = null;
        const { intent, window } = conversation.state();
        if (intent.type === "history" && (!before?.atBottom || window?.hasMoreAfter)) movedAway = true;
      }
      restore(before);
      measure();
    },

    /** Whether the reader is at the end, and stays there. */
    follows: () => atBottom && !movedAway && !userScrolling,

    /** The down arrow. */
    async scrollDown() {
      const now = stops();
      // Any choice retires where a quote was tapped: it is the destination, or it was not ahead.
      replyOrigin = null;
      const destination = destinationOf(now.replyOrigin, now.firstUnread);
      // Only landing on the first unread message uses it up; jumping over it is not reading it.
      if (destination.type === "firstUnread") passedFirstUnread = true;
      else sawFirstUnread = false;
      if (destination.type === "latest") await showLatest();
      else await show(destination.messageIdHex, destination.type === "firstUnread" ? "top" : "center");
    },

    showLatest,

    /** Shows a message, from the quote in `from` if it was tapped there: the down arrow then leads back to it. */
    async showMessage(id: string, from: string | null = null) {
      const origin = from === null ? null : { messageIdHex: from, key: keyOf(from) };
      if (origin) replyOrigin = origin;
      const shown = await show(id);
      if (!shown && origin && replyOrigin === origin) replyOrigin = null;
    },
  };
}

export type TimelineViewport = ReturnType<typeof createTimelineViewport>;
