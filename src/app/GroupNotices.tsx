// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/AppState.swift (observeRuntimeEvents, handleRuntimeEvent: the
// group change notices)
// Tells a change of a group that was not made, as a toast, while the chats are shown.
import { useEffect, useLayoutEffect, useRef } from "react";
import type { Backend } from "../backend/backend";
import { useBackend } from "../backend/context";
import { useBackendEvent } from "../backend/hooks";
import { useChatScope } from "../features/chats/useChats";
import { createGroupNotices, type GroupNotices as Notices } from "../features/groups/lifecycle/notices";
import { useSession } from "./context";

/** What was told is remembered for the app's life, not a screen's. */
const ofBackend = new WeakMap<Backend, Notices>();

function noticesOf(backend: Backend): Notices {
  const known = ofBackend.get(backend);
  if (known) return known;
  const made = createGroupNotices(backend);
  ofBackend.set(backend, made);
  return made;
}

export function GroupNotices() {
  const backend = useBackend();
  const notices = noticesOf(backend);
  const { accounts } = useSession();
  const { state } = useChatScope();
  const scope = state.status === "ready" ? state.data : null;
  const scopeId = scope?.scopeId ?? null;
  const accountIdHex = scope?.accountIdHex ?? null;

  const signedIn = useRef<(accountIdHex: string) => boolean>(() => false);
  const current = useRef<{ scopeId: string; accountIdHex: string } | null>(null);
  useLayoutEffect(() => {
    signedIn.current = (id: string) =>
      accounts.some((account) => account.accountIdHex.toLowerCase() === id.toLowerCase() && !account.signedOut);
    current.current = scopeId && accountIdHex ? { scopeId, accountIdHex } : null;
  }, [accounts, scopeId, accountIdHex]);

  useBackendEvent("groupNoticeRaised", (raised) => notices.raise(raised, current.current, signedIn.current));

  useEffect(() => {
    if (!scopeId || !accountIdHex) return;
    let live = true;
    void notices.catchUp({ scopeId, accountIdHex }, (id) => signedIn.current(id), () => live);
    return () => {
      live = false;
    };
  }, [notices, scopeId, accountIdHex]);

  return null;
}
