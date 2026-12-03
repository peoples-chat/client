// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatsListViewModel.swift (the window's states), with the
// groups of MDK's Left view shown among the chats, as the design's chat list draws a group you left (5.2.1); White Noise
// keeps them behind its Left filter.
// MDK's Chats and Left views never hold the same chat, and order their rows alike: pinned first by their place, then the
// newest activity, then the group id (storage-sqlite's chat_list/pages.rs). The left groups are merged into the chats'
// window where they fall within it.
import { useCallback, useMemo } from "react";
import type { ChatListViewQuery, PresentedChatRow } from "../../backend/backend";
import type { ChatListState } from "../../backend/chatList";
import { type ChatWindow, useChatWindow } from "./useChats";

/** MDK's order of rows in every view: negative when `a` is above `b`. */
export function compareRows({ row: a }: PresentedChatRow, { row: b }: PresentedChatRow): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.pinned) {
    const place = (a.pinnedPosition ?? 0) - (b.pinnedPosition ?? 0);
    if (place !== 0) return place;
  }
  const activity = Math.max(b.activitySortAt, 0) - Math.max(a.activitySortAt, 0);
  if (activity !== 0) return activity;
  return a.groupIdHex < b.groupIdHex ? -1 : a.groupIdHex > b.groupIdHex ? 1 : 0;
}

/**
 * The chats with the left groups among them: those that are not archived among the chats, the archived ones among the
 * archived chats. Declining an invitation leaves the group and archives it (marmot-app's `decline_group_invite`), so a
 * declined request is not among the chats. A left group above the first row of a window that has more before it, or below
 * the last row of one that has more after it, waits until the chats' window reaches it. The order of each window is kept
 * as MDK gave it.
 */
export function mergeLeft(chats: ChatListState, left: ChatListState | null, archived = false): ChatListState {
  if (!left) return chats;
  const first = chats.rows[0];
  const last = chats.rows.at(-1);
  const within = left.rows.filter((row) => {
    if (row.row.archived !== archived) return false;
    if (!first || !last) return !chats.hasMoreBefore && !chats.hasMoreAfter;
    if (chats.hasMoreBefore && compareRows(row, first) < 0) return false;
    return !(chats.hasMoreAfter && compareRows(row, last) > 0);
  });
  const hasMoreAfter = chats.hasMoreAfter || left.hasMoreAfter;
  if (within.length === 0) return hasMoreAfter === chats.hasMoreAfter ? chats : { ...chats, hasMoreAfter };
  const rows: PresentedChatRow[] = [];
  let next = 0;
  for (const row of chats.rows) {
    for (let early = within[next]; early && compareRows(early, row) < 0; early = within[++next]) rows.push(early);
    rows.push(row);
  }
  rows.push(...within.slice(next));
  let { anchor } = chats;
  if (anchor.type === "retained" || anchor.type === "recovered") {
    // The anchor's place among the rows shown.
    const id = anchor.groupIdHex;
    const place = rows.findIndex(({ row }) => row.groupIdHex === id);
    if (place >= 0) anchor = { ...anchor, index: place };
  }
  return { ...chats, rows, anchor, hasMoreAfter };
}

/** The Left view's part of a query over the Chats or the Archived view; nothing for the Unread view. */
export function leftQuery(query: ChatListViewQuery): ChatListViewQuery | null {
  return query.view === "chats" || query.view === "archived" ? { ...query, view: "left" } : null;
}

/** No chats: what the left groups are merged into when only they matched a search. */
const noChats = (left: ChatListState): ChatListState => ({
  ...left,
  rows: [],
  hasMoreBefore: false,
  hasMoreAfter: false,
  anchor: { type: "top" },
});

/**
 * Follows `query` with the left groups of `left` among them: the archived ones on the Archived page, the others among the
 * chats. Without `query` only the left groups are shown.
 */
export function useChatWindowWithLeft(
  scopeId: string,
  query: ChatListViewQuery | null,
  left: ChatListViewQuery | null,
  { initialRows = null, archived = false }: { initialRows?: number | null; archived?: boolean } = {},
): ChatWindow {
  const chats = useChatWindow(scopeId, query, initialRows);
  const departed = useChatWindow(scopeId, left, initialRows);
  const settled = (asked: ChatListViewQuery | null, window: ChatWindow) =>
    asked === null || window.list !== null || window.error !== undefined;
  const ready = settled(query, chats) && settled(left, departed);
  const list = useMemo(() => {
    if (!ready) return null;
    const base = chats.list ?? (departed.list && noChats(departed.list));
    return base && mergeLeft(base, departed.list, archived);
  }, [chats.list, departed.list, ready, archived]);

  const { page: pageChats, setVisibleAnchor: anchorChats, returnToTop: topOfChats, retry: retryChats } = chats;
  const { page: pageLeft, returnToTop: topOfLeft, retry: retryLeft } = departed;
  const chatsList = chats.list;
  const page = useCallback<ChatWindow["page"]>(
    (direction, anchor) => {
      // The left groups' window only grows: it is never anchored, and starts at the top.
      if (direction === "backward" || chatsList?.hasMoreAfter) pageChats(direction, anchor);
      else pageLeft("forward");
    },
    [chatsList, pageChats, pageLeft],
  );
  const setVisibleAnchor = useCallback(
    (id: string) => {
      // The chats' window keeps the rows around the nearest chat of its own.
      const rows = list?.rows ?? [];
      const at = Math.max(0, rows.findIndex(({ row }) => row.groupIdHex === id));
      const own = new Set(chatsList?.rows.map(({ row }) => row.groupIdHex));
      const nearest = [...rows.slice(at), ...rows.slice(0, at).reverse()].find(({ row }) => own.has(row.groupIdHex));
      if (nearest) anchorChats(nearest.row.groupIdHex);
    },
    [list, chatsList, anchorChats],
  );
  const returnToTop = useCallback(async () => {
    await Promise.all([topOfChats(), topOfLeft()]);
  }, [topOfChats, topOfLeft]);
  const retry = useCallback(() => {
    retryChats();
    retryLeft();
  }, [retryChats, retryLeft]);

  return {
    list,
    error: chats.error ?? departed.error,
    paging: chats.paging || departed.paging,
    page,
    setVisibleAnchor,
    returnToTop,
    retry,
  };
}

