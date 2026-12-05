// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/chats/ChatFolderChipModel.kt
// (each folder's member and unread counts) and ui/settings/ChatFoldersScreen.kt (folderChatCount)
// How many chats each folder holds, as MDK counts them over every chat, loaded or not.
import { useEffect, useState } from "react";
import type { ChatListViewQuery } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { followChatList } from "../../../backend/chatList";
import { untilListReady } from "../../../backend/chatListQuery";
import { useBackend } from "../../../backend/context";
import type { FolderQuery } from "./query";

/** A chip shows at most 99, then "99+": a window of 100 tells which. */
export const UNREAD_ROWS = 100;
export const MAX_VISIBLE_COUNT = 99;

export interface ChipCount {
  /** Whether the folder holds a chat; `null` while it is not known. */
  some: boolean | null;
  /** Chats with an unread badge, up to `UNREAD_ROWS`; `null` while not known. */
  unread: number | null;
}

/** Each folder followed live: one row of its chats, and its unread chats up to what a chip shows. */
export function useChipCounts(
  scopeId: string,
  folders: readonly { id: string; query: FolderQuery }[],
): ReadonlyMap<string, ChipCount> {
  const backend = useBackend();
  const key = JSON.stringify([scopeId, folders]);
  const [counts, setCounts] = useState<{ key: string; counts: ReadonlyMap<string, ChipCount> }>();

  useEffect(() => {
    const [, asked] = JSON.parse(key) as [string, { id: string; query: FolderQuery }[]];
    let current: ReadonlyMap<string, ChipCount> = new Map(asked.map(({ id }) => [id, { some: null, unread: null }]));
    const change = (id: string, part: Partial<ChipCount>) => {
      const before = current.get(id) ?? { some: null, unread: null };
      current = new Map(current).set(id, { ...before, ...part });
      setCounts({ key, counts: current });
    };
    const follow = (query: ChatListViewQuery, rows: number, onRows: (count: number) => void) =>
      followChatList(backend, scopeId, query, { onChange: (state) => onRows(state.rows.length) }, rows);
    const windows = asked.flatMap(({ id, query }) => [
      follow(query.chats, 1, (count) => change(id, { some: count > 0 })),
      follow(query.unread, UNREAD_ROWS, (count) => change(id, { unread: count })),
    ]);
    return () => {
      for (const window of windows) window.stop();
    };
  }, [backend, scopeId, key]);

  return counts?.key === key ? counts.counts : new Map();
}

/** What a chip writes: nothing for none, "99+" past 99. */
export const visibleCount = (count: number | null): string | null =>
  count === null || count <= 0 ? null : count > MAX_VISIBLE_COUNT ? `${MAX_VISIBLE_COUNT}+` : String(count);

export type Total = { status: "loading" } | { status: "ready"; count: number } | { status: "failed" };

/** How many chats each query matches, read once for each set of queries. */
export function useTotals(scopeId: string, queries: readonly { id: string; query: ChatListViewQuery }[]) {
  const { commands } = useBackend();
  const key = JSON.stringify([scopeId, queries]);
  const [totals, setTotals] = useState<{ key: string; totals: ReadonlyMap<string, Total> }>();

  useEffect(() => {
    const [, asked] = JSON.parse(key) as [string, { id: string; query: ChatListViewQuery }[]];
    const stop = new AbortController();
    let current: ReadonlyMap<string, Total> = new Map();
    for (const { id, query } of asked) {
      unwrap(untilListReady(() => commands.chatListIds(scopeId, query), { signal: stop.signal })).then(
        (ids) => settle(id, { status: "ready", count: ids.length }),
        () => settle(id, { status: "failed" }),
      );
    }
    function settle(id: string, total: Total) {
      if (stop.signal.aborted) return;
      current = new Map(current).set(id, total);
      setTotals({ key, totals: current });
    }
    return () => stop.abort();
  }, [commands, scopeId, key]);

  const held = totals?.key === key ? totals.totals : undefined;
  return (id: string): Total => held?.get(id) ?? { status: "loading" };
}
