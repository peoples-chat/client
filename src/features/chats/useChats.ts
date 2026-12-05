// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatsListViewModel.swift (the window's states) and
// whitenoise-mac/whitenoise-mac/Features/ChatList/ChatListSearchViewModel.swift
// The active account's chats, as the screens load and follow them.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useApp } from "../../app/context";
import type {
  ChatListPageDirection,
  ChatListView,
  ChatListViewQuery,
  PresentedChatRow,
} from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { type ChatListState, type ChatListWindow, followChatList } from "../../backend/chatList";
import {
  MAX_SHOWN_MATCHES,
  SEARCH_WINDOW_ROWS,
  searchQuery,
  searchWindowQuery,
  unfilteredQuery,
  untilListReady,
} from "../../backend/chatListQuery";
import { useBackend } from "../../backend/context";
import type { Loadable } from "../../backend/hooks";
import type { ChatScope } from "./scope";

export type { ChatScope };

/** The active account's scope; `null` when no account is active. One owner holds it for every screen. */
export function useChatScope(): { state: Loadable<ChatScope | null>; reload: () => void } {
  const { scope } = useApp();
  return { state: useSyncExternalStore(scope.subscribe, scope.state), reload: scope.reload };
}

export interface ChatWindow {
  /** `null` until the first rows are there. */
  list: ChatListState | null;
  /** Why it could not be read. The last rows stay. */
  error: unknown;
  paging: boolean;
  page(direction: ChatListPageDirection, anchor?: string): void;
  setVisibleAnchor(groupIdHex: string): void;
  /** Settles once the top is there, or it failed. */
  returnToTop(): Promise<void>;
  retry(): void;
}

/** Follows the chats that `query` matches; nothing for no query. */
export function useChatWindow(
  scopeId: string,
  query: ChatListViewQuery | null,
  initialRows: number | null = null,
): ChatWindow {
  const backend = useBackend();
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([scopeId, query, initialRows, attempt]);
  const [shown, setShown] = useState<{ key: string; list: ChatListState | null; error: unknown }>();
  const [paging, setPaging] = useState(false);
  const opened = useRef<ChatListWindow | null>(null);

  useEffect(() => {
    const [, asked] = JSON.parse(key) as [string, ChatListViewQuery | null];
    if (asked === null) return;
    const window = followChatList(
      backend,
      scopeId,
      asked,
      {
        onChange: (list) => setShown({ key, list, error: undefined }),
        onError: (error) =>
          setShown((before) => ({ key, list: before?.key === key ? before.list : null, error })),
      },
      initialRows,
    );
    opened.current = window;
    setPaging(false);
    return () => {
      opened.current = null;
      window.stop();
    };
  }, [backend, scopeId, initialRows, key]);

  const page = useCallback((direction: ChatListPageDirection, anchor?: string) => {
    const window = opened.current;
    if (!window) return;
    setPaging(true);
    if (anchor !== undefined) void window.setVisibleAnchor(anchor);
    void window.page(direction).finally(() => {
      if (opened.current === window) setPaging(false);
    });
  }, []);
  const setVisibleAnchor = useCallback((id: string) => void opened.current?.setVisibleAnchor(id), []);
  const returnToTop = useCallback(async () => opened.current?.returnToTop(), []);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);

  const current = shown?.key === key ? shown : undefined;
  return {
    list: current?.list ?? null,
    error: current?.error,
    paging,
    page,
    setVisibleAnchor,
    returnToTop,
    retry,
  };
}

/** The whole list: the Chats view, with the groups of the Left view among them (see `withLeft.ts`). */
export const allChatsQuery: ChatListViewQuery = unfilteredQuery("chats");

/** The Archived page (s-m-archived): archived chats that were not left. */
export const archivedQuery: ChatListViewQuery = unfilteredQuery("archived");

const SEARCH_DEBOUNCE_MS = 200;

export type ChatSearch =
  | { phase: "searching" }
  | { phase: "failed" }
  /**
   * `query` is the window that shows the matching chats, `left` the one of the matching left groups among them; nothing
   * when there are none.
   */
  | { phase: "ready"; query: ChatListViewQuery | null; left: ChatListViewQuery | null; truncated: boolean };

/** What `text`, which is not blank, finds in the list. The matches are read once; the windows keep them live. */
export function useChatSearch(scopeId: string, text: string): { search: ChatSearch; retry(): void } {
  const { commands } = useBackend();
  const [attempt, setAttempt] = useState(0);
  const trimmed = text.trim();
  const key = JSON.stringify([scopeId, trimmed, attempt]);
  const [settled, setSettled] = useState<{ key: string; search: ChatSearch }>();

  useEffect(() => {
    // The chats and the groups that stay among them after you left.
    const chatsQuery = searchQuery(trimmed, "chats");
    const leftQuery = searchQuery(trimmed, "left");
    if (!chatsQuery || !leftQuery) return;
    const stop = new AbortController();
    const settle = (search: ChatSearch) => {
      if (!stop.signal.aborted) setSettled({ key, search });
    };
    const find = async (view: ChatListView, query: ChatListViewQuery) => {
      const read = () => commands.chatListIds(scopeId, query);
      const ids = await unwrap(untilListReady(read, { signal: stop.signal }));
      return { ids, query: ids.length === 0 ? null : searchWindowQuery(ids, view) };
    };
    const run = async () => {
      try {
        const [chats, left] = await Promise.all([find("chats", chatsQuery), find("left", leftQuery)]);
        settle({
          phase: "ready",
          query: chats.query,
          left: left.query,
          truncated: chats.ids.length + left.ids.length > MAX_SHOWN_MATCHES,
        });
      } catch {
        settle({ phase: "failed" });
      }
    };
    const timer = setTimeout(() => void run(), SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [commands, scopeId, trimmed, key]);

  return {
    search: settled?.key === key ? settled.search : { phase: "searching" },
    retry: useCallback(() => setAttempt((count) => count + 1), []),
  };
}

export const searchRows = SEARCH_WINDOW_ROWS;

const presenceQueries = (["chats", "archived", "left"] as const).map((view) => unfilteredQuery(view));

/** Whether the account has any chat at all, in whatever view. `null` while it is not known. */
export function useHasChats(scopeId: string): boolean | null {
  const backend = useBackend();
  const [known, setKnown] = useState<{ scopeId: string; some: readonly (boolean | null)[] }>();

  useEffect(() => {
    let some: readonly (boolean | null)[] = presenceQueries.map(() => null);
    const windows = presenceQueries.map((query, index) =>
      followChatList(
        backend,
        scopeId,
        query,
        {
          onChange({ rows }) {
            some = some.map((before, place) => (place === index ? rows.length > 0 : before));
            setKnown({ scopeId, some });
          },
        },
        1,
      ),
    );
    return () => {
      for (const window of windows) window.stop();
    };
  }, [backend, scopeId]);

  if (known?.scopeId !== scopeId) return null;
  if (known.some.includes(true)) return true;
  return known.some.includes(null) ? null : false;
}

/**
 * One chat's row, kept up to date while it is in the list's views. The row the list drew is there at once. `undefined` while
 * it is not known.
 */
export function useChatRow(scopeId: string, groupIdHex: string): PresentedChatRow | undefined {
  const { scope } = useApp();
  const subscribe = useCallback(
    (listener: () => void) => scope.followRow(scopeId, groupIdHex, listener),
    [scope, scopeId, groupIdHex],
  );
  return useSyncExternalStore(subscribe, () => scope.rowOf(scopeId, groupIdHex));
}

/** Keeps the rows the list draws, so that a tapped chat opens with its row. */
export function useRememberRows(scopeId: string, rows: readonly PresentedChatRow[] | undefined) {
  const { scope } = useApp();
  useEffect(() => {
    if (rows) scope.remember(scopeId, rows);
  }, [scope, scopeId, rows]);
}
