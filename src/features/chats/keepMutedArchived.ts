// SPDX-License-Identifier: AGPL-3.0-only
// "Keep muted chats archived" (m-storage, 1.8.10), which White Noise does not have. While it is on, the chat list archives
// each chat that is muted, with the archive command of the row's menu (whitenoise-ios/whitenoise-ios/Chats/
// ChatsListView.swift, setArchived), so that the Archived chip, its count and every device agree. A muted chat that comes
// back among the chats, because it was unarchived or for any other reason, is archived again. Unmuting does not
// unarchive: it is the user's to bring back.
import { useEffect, useRef } from "react";
import type { ChatListViewQuery } from "../../backend/backend";
import { unfilteredQuery } from "../../backend/chatListQuery";
import { useBackend } from "../../backend/context";
import { useKeepMutedArchived } from "./preferences";
import { useChatWindow } from "./useChats";

/** The muted chats among the active ones, which MDK keeps up to date as mutes start and end. */
export const mutedChatsQuery: ChatListViewQuery = unfilteredQuery("chats", "muted");

/** MDK's largest window: muted chats are few, and the next ones come as these leave it. */
const rows = 100;

export function useArchiveMutedChats(scopeId: string) {
  const on = useKeepMutedArchived();
  const { commands } = useBackend();
  const { list } = useChatWindow(scopeId, on ? mutedChatsQuery : null, rows);
  /** Asked once while it stays among the muted chats: a refusal is not asked again in a loop. */
  const asked = useRef(new Set<string>());

  useEffect(() => {
    if (!on) {
      asked.current.clear();
      return;
    }
    const shown = list?.rows ?? [];
    const present = new Set(shown.map(({ row }) => row.groupIdHex));
    for (const id of asked.current) if (!present.has(id)) asked.current.delete(id);
    for (const { row, actions } of shown) {
      const id = row.groupIdHex;
      if (!actions.canArchive || row.archived || asked.current.has(id)) continue;
      asked.current.add(id);
      // Nothing to say when it fails: the chat stays in the list, as it would without the switch.
      void commands.setGroupArchived(scopeId, id, true).catch(() => {});
    }
  }, [on, list, commands, scopeId]);
}
