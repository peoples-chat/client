// SPDX-License-Identifier: AGPL-3.0-only
// The chats of the call log's rows, for their names and pictures: one chat list window per view for all of them, filtered
// to their ids (the chat list's `groupIds` filter, as chats/scope.ts follows one chat's row).
import { useEffect, useMemo, useState } from "react";
import type { PresentedChatRow } from "../../../backend/backend";
import { followChatList } from "../../../backend/chatList";
import { useBackend } from "../../../backend/context";

/** The views a chat can be in: a call can be in a chat that was archived or left since. */
const views = ["chats", "archived", "left"] as const;

/** The rows of the chats `groupIds`, by id, as they are known. */
export function useLogChats(scopeId: string, groupIds: readonly string[]): ReadonlyMap<string, PresentedChatRow> {
  const backend = useBackend();
  // The same chats in another order are the same windows.
  const key = useMemo(() => [...new Set(groupIds)].sort().join(","), [groupIds]);
  const [rows, setRows] = useState<{ key: string; byView: Record<string, PresentedChatRow[]> }>({ key: "", byView: {} });

  useEffect(() => {
    if (key === "") return;
    const ids = key.split(",");
    const windows = views.map((view) =>
      followChatList(
        backend,
        scopeId,
        { view, filter: [{ type: "groupIds", groupIds: ids }] },
        {
          onChange: ({ rows: found }) =>
            setRows((before) => ({
              key,
              byView: { ...(before.key === key ? before.byView : {}), [view]: found },
            })),
        },
        ids.length,
      ),
    );
    return () => {
      for (const window of windows) window.stop();
    };
  }, [backend, scopeId, key]);

  return useMemo(() => {
    const byId = new Map<string, PresentedChatRow>();
    if (rows.key !== key) return byId;
    for (const view of views) for (const row of rows.byView[view] ?? []) byId.set(row.row.groupIdHex, row);
    return byId;
  }, [rows, key]);
}
