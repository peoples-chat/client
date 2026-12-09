// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise has no note to self. Which chats are the active account's note to self (#395), for screens.
import { useEffect, useSyncExternalStore } from "react";
import { useActiveAccount, useActiveScopeId } from "../../app/context";
import type { PresentedChatRow } from "../../backend/backend";
import { useOptionalBackend } from "../../backend/context";
import { mayBeNoteToSelf, noteStoreOf } from "./noteToSelf";

const noStore = () => () => {};
const none = () => 0;
const nothing: ReadonlySet<string> = new Set();

/** Which of `chats` are notes to self, and whether that is known of all of them yet. */
export function useNotesToSelfKnown(chats: readonly (PresentedChatRow | undefined)[]): {
  notes: ReadonlySet<string>;
  settled: boolean;
} {
  const backend = useOptionalBackend();
  const scopeId = useActiveScopeId();
  const ownAccountIdHex = useActiveAccount()?.accountIdHex ?? null;
  const store = backend && scopeId !== null && ownAccountIdHex !== null ? noteStoreOf(backend, scopeId, ownAccountIdHex) : null;
  useSyncExternalStore(store?.subscribe ?? noStore, store?.version ?? none);
  const candidates = chats.flatMap((chat) => (chat && mayBeNoteToSelf(chat) ? [chat.row.groupIdHex] : []));
  const key = candidates.join();
  useEffect(() => {
    if (store && key !== "") store.check(key.split(","));
  }, [store, key]);
  if (!store || candidates.length === 0) return { notes: nothing, settled: true };
  const notes = new Set(candidates.filter((id) => store.is(id)));
  return { notes: notes.size === 0 ? nothing : notes, settled: candidates.every((id) => store.knows(id)) };
}

/** The ids of those of `chats` that are the active account's note to self. Empty until their members are read. */
export function useNotesToSelf(chats: readonly (PresentedChatRow | undefined)[]): ReadonlySet<string> {
  return useNotesToSelfKnown(chats).notes;
}

/** Whether `chat` is the active account's note to self. False until its members are read. */
export function useIsNoteToSelf(chat: PresentedChatRow | undefined): boolean {
  const notes = useNotesToSelf([chat]);
  return chat !== undefined && notes.has(chat.row.groupIdHex);
}
