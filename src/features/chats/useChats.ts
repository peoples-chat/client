// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatsListViewModel.swift (the window's states) and
// whitenoise-mac/whitenoise-mac/Features/ChatList/ChatListSearchViewModel.swift
// The active account's chats, as the screens load and follow them.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSession } from "../../app/context";
import type {
  Backend,
  ChatListCondition,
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
import { useBackendEvent, useLoad } from "../../backend/hooks";

export interface ChatScope {
  scopeId: string;
  accountIdHex: string;
}

const activating = new WeakMap<Backend, { accountRef: string; scope: Promise<ChatScope> }>();

/**
 * Activates an account, once for all who ask for the same one meanwhile, as the list and the pane do: of two calls the back
 * end answers the first with `scopeClosed`.
 */
function activate(backend: Backend, accountRef: string): Promise<ChatScope> {
  const underWay = activating.get(backend);
  if (underWay?.accountRef === accountRef) return underWay.scope;
  const own = { accountRef, scope: unwrap(backend.commands.activateAccountScope(accountRef)) };
  activating.set(backend, own);
  const done = () => {
    if (activating.get(backend) === own) activating.delete(backend);
  };
  own.scope.then(done, done);
  return own.scope;
}

/** The active account's scope; `null` when no account is active. */
export function useChatScope() {
  const backend = useBackend();
  const { activeAccountRef } = useSession();
  const load = useCallback(
    async (): Promise<ChatScope | null> => (activeAccountRef === null ? null : activate(backend, activeAccountRef)),
    [backend, activeAccountRef],
  );
  const { state, reload } = useLoad(load);
  const accountIdHex = state.status === "ready" ? state.data?.accountIdHex : undefined;
  // A failed sign-out activates the account again in a new scope. Another account's scope is not for this screen.
  useBackendEvent("accountScopeChanged", ({ scope }) => {
    if (scope && scope.accountIdHex === accountIdHex) reload();
  });
  return { state, reload };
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

/** Follows the chats that `query` matches. */
export function useChatWindow(scopeId: string, query: ChatListViewQuery, initialRows: number | null = null): ChatWindow {
  const backend = useBackend();
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([scopeId, query, initialRows, attempt]);
  const [shown, setShown] = useState<{ key: string; list: ChatListState | null; error: unknown }>();
  const [paging, setPaging] = useState(false);
  const opened = useRef<ChatListWindow | null>(null);

  useEffect(() => {
    const [, asked] = JSON.parse(key) as [string, ChatListViewQuery];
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

/** The filters above the list. MDK has no view of its own for groups. */
export const filters = ["all", "unread", "groups", "archived", "left"] as const;
export type ChatFilter = (typeof filters)[number];

const filterQueries: Record<ChatFilter, { view: ChatListView; condition?: ChatListCondition }> = {
  all: { view: "chats" },
  unread: { view: "unread" },
  groups: { view: "chats", condition: "group" },
  archived: { view: "archived" },
  left: { view: "left" },
};

export function filterQuery(filter: ChatFilter): ChatListViewQuery {
  const { view, condition } = filterQueries[filter];
  return unfilteredQuery(view, condition);
}

const SEARCH_DEBOUNCE_MS = 200;

export type ChatSearch =
  | { phase: "searching" }
  | { phase: "failed" }
  /** `query` is the window that shows the matches; nothing when there are none. */
  | { phase: "ready"; query: ChatListViewQuery | null; truncated: boolean };

/** What `text`, which is not blank, finds in a filter. The matches are read once; the window keeps them live. */
export function useChatSearch(scopeId: string, text: string, filter: ChatFilter): { search: ChatSearch; retry(): void } {
  const { commands } = useBackend();
  const [attempt, setAttempt] = useState(0);
  const trimmed = text.trim();
  const key = JSON.stringify([scopeId, trimmed, filter, attempt]);
  const [settled, setSettled] = useState<{ key: string; search: ChatSearch }>();

  useEffect(() => {
    const { view, condition } = filterQueries[filter];
    const query = searchQuery(trimmed, view, condition);
    if (!query) return;
    const stop = new AbortController();
    const settle = (search: ChatSearch) => {
      if (!stop.signal.aborted) setSettled({ key, search });
    };
    const run = async () => {
      try {
        const read = () => commands.chatListIds(scopeId, query);
        const ids = await unwrap(untilListReady(read, { signal: stop.signal }));
        settle({
          phase: "ready",
          query: ids.length === 0 ? null : searchWindowQuery(ids, view, condition),
          truncated: ids.length > MAX_SHOWN_MATCHES,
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
  }, [commands, scopeId, trimmed, filter, key]);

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

/** One chat's row, kept up to date while it is in the list's views. `undefined` while it is not known. */
export function useChatRow(scopeId: string, groupIdHex: string): PresentedChatRow | undefined {
  const query = useMemo(
    (): ChatListViewQuery[] =>
      (["chats", "archived", "left"] as const).map((view) => ({
        view,
        filter: [{ type: "groupIds", groupIds: [groupIdHex] }],
      })),
    [groupIdHex],
  );
  const backend = useBackend();
  const [row, setRow] = useState<PresentedChatRow>();
  useEffect(() => {
    // A chat that moves between the views leaves one before it is in the other: the last row stays meanwhile.
    const windows = query.map((asked) =>
      followChatList(backend, scopeId, asked, { onChange: ({ rows }) => rows[0] && setRow(rows[0]) }, 1),
    );
    return () => {
      for (const window of windows) window.stop();
    };
  }, [backend, scopeId, query]);
  return row;
}
