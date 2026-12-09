// SPDX-License-Identifier: AGPL-3.0-only
// Which of the call log's chats can be called back: the rules of the chats' own call buttons (entry.tsx, #997), so that
// the log offers a call exactly where the chat would. Calls go through `requestCall`, as the chats' do.
import { useCallback } from "react";
import type { PresentedChatRow } from "../../../backend/backend";
import { isKnownNoteToSelf } from "../../chats/noteToSelf";
import { useBlockList } from "../../safety/blockList";
import { offersCalls, useCallsAvailable, writableRow } from "../entry";

/** Whether a chat of the log offers a call: a chat of two one can write in, with nobody blocked, in a build with calls. */
export function useCallBack(scopeId: string, ownAccountIdHex: string): (chat: PresentedChatRow | undefined) => boolean {
  const available = useCallsAvailable();
  const { list, state } = useBlockList(scopeId);
  return useCallback(
    (chat) => {
      const peer = chat?.presentation.peerId ?? null;
      const blocked = peer !== null && state.loaded && list.isBlocked(peer);
      return offersCalls({
        chat,
        noteToSelf: chat !== undefined && isKnownNoteToSelf(chat),
        ownAccountIdHex,
        available,
        blocked,
        canWrite: chat !== undefined && writableRow(chat),
      });
    },
    [available, list, state, ownAccountIdHex],
  );
}
