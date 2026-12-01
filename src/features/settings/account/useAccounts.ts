// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AccountStore.swift and
// whitenoise-mac/whitenoise-mac/Features/ChatList/AccountAttentionViewModel.swift
import { useCallback, useEffect, useState } from "react";
import { useSession } from "../../../app/context";
import type { AccountAttention, AccountAttentionState, AccountItem, AccountList, Backend } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { useBackendEvent, useLoad } from "../../../backend/hooks";
import { followSubscription } from "../../../backend/subscription";

export type AccountsState =
  /** The app has no accounts yet: its session has no source of them. */
  | { status: "none" }
  | { status: "loading" }
  | { status: "failed"; error: unknown }
  | { status: "ready"; accounts: AccountItem[]; active: AccountItem | null };

/** Never back to an older list. */
function newer(one: AccountList | null, other: AccountList | null): AccountList | null {
  if (!one || !other) return one ?? other;
  return BigInt(one.revision) >= BigInt(other.revision) ? one : other;
}

/** The last list, so that a screen that opens has it at once. It is read again all the same. */
const known = new WeakMap<Backend, AccountList>();

export function useAccounts(): { state: AccountsState; reload: () => void } {
  const backend = useBackend();
  const { accounts, activeAccountRef } = useSession();
  const connected = accounts !== null;
  const load = useCallback(
    async () => (connected ? unwrap(backend.commands.listAccounts()) : null),
    [backend, connected],
  );
  const { state, reload } = useLoad<AccountList | null>(load);
  const [heard, setHeard] = useState<AccountList | null>(() => known.get(backend) ?? null);
  useBackendEvent("accountsChanged", ({ list }) => setHeard((last) => newer(list, last)));
  const list = newer(state.status === "ready" ? state.data : null, heard);
  useEffect(() => {
    const latest = newer(list, known.get(backend) ?? null);
    if (latest) known.set(backend, latest);
  }, [backend, list]);

  if (!connected) return { state: { status: "none" }, reload };
  if (list) {
    const active = list.accounts.find(({ label, signedOut }) => label === activeAccountRef && !signedOut) ?? null;
    return { state: { status: "ready", accounts: list.accounts, active }, reload };
  }
  return { state: state.status === "failed" ? state : { status: "loading" }, reload };
}

/** What is unread in each signed-in account, by its id. */
export function useAttention(): ReadonlyMap<string, AccountAttentionState> {
  const backend = useBackend();
  const [attention, setAttention] = useState<ReadonlyMap<string, AccountAttentionState>>(new Map());
  useEffect(() => {
    const show = ({ accounts }: AccountAttention) =>
      setAttention(new Map(accounts.map(({ accountIdHex, state }) => [accountIdHex, state])));
    return followSubscription<AccountAttention>(backend, (channel) => backend.commands.openAccountAttention(channel), {
      onSnapshot: show,
      onUpdate: show,
    });
  }, [backend]);
  return attention;
}
