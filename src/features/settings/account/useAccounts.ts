// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AccountStore.swift and
// whitenoise-mac/whitenoise-mac/Features/ChatList/AccountAttentionViewModel.swift
import { useCallback, useEffect, useState } from "react";
import { useSession } from "../../../app/context";
import type {
  AccountAttention,
  AccountAttentionEntry,
  AccountItem,
  AccountList,
  Backend,
  ProfileMark,
  RootProfiles,
} from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { useBackendEvent, useLoad } from "../../../backend/hooks";
import { followSubscription } from "../../../backend/subscription";

export interface ProfileRow {
  account: AccountItem;
  mark: ProfileMark | null;
}

/**
 * What the core says of the profiles (core/crates/domain/src/session/root/profiles.rs), with the accounts read here.
 */
export interface Profiles {
  /** The signed-in accounts, the active one first. */
  signedIn: ProfileRow[];
  /** What the switcher offers besides the active one. */
  others: AccountItem[];
  /** Those that only their key brings back. */
  keyMissing: AccountItem[];
}

export type AccountsState =
  | { status: "loading" }
  | { status: "failed"; error: unknown }
  | { status: "ready"; accounts: AccountItem[]; active: AccountItem | null; profiles: Profiles };

/** Never back to an older list. */
function newer(one: AccountList | null, other: AccountList | null): AccountList | null {
  if (!one || !other) return one ?? other;
  return BigInt(one.revision) >= BigInt(other.revision) ? one : other;
}

/** The core's refs, each with its account in `accounts`; one that is not there yet is left out. */
function joined(profiles: RootProfiles, accounts: readonly AccountItem[]): Profiles {
  const byRef = new Map(accounts.map((account) => [account.label, account]));
  const found = (ref: string) => byRef.get(ref) ?? [];
  return {
    signedIn: profiles.signedIn.flatMap(({ accountRef, mark }) => {
      const account = byRef.get(accountRef);
      return account ? [{ account, mark }] : [];
    }),
    others: profiles.others.flatMap(found),
    keyMissing: profiles.keyMissing.flatMap(found),
  };
}

/** The last list, so that a screen that opens has it at once. It is read again all the same. */
const known = new WeakMap<Backend, AccountList>();

export function useAccounts(): { state: AccountsState; reload: () => void } {
  const backend = useBackend();
  const { activeAccountRef, profiles } = useSession();
  const load = useCallback(() => unwrap(backend.commands.listAccounts()), [backend]);
  const { state, reload } = useLoad<AccountList>(load);
  const [heard, setHeard] = useState<AccountList | null>(() => known.get(backend) ?? null);
  useBackendEvent("accountsChanged", ({ list }) => setHeard((last) => newer(list, last)));
  const list = newer(state.status === "ready" ? state.data : null, heard);
  useEffect(() => {
    const latest = newer(list, known.get(backend) ?? null);
    if (latest) known.set(backend, latest);
  }, [backend, list]);

  if (list) {
    const active = list.accounts.find(({ label, signedOut }) => label === activeAccountRef && !signedOut) ?? null;
    const shown = joined(profiles, list.accounts);
    return { state: { status: "ready", accounts: list.accounts, active, profiles: shown }, reload };
  }
  return { state: state.status === "failed" ? state : { status: "loading" }, reload };
}

export interface Attention {
  /** Each signed-in account's, by its id. */
  accounts: ReadonlyMap<string, AccountAttentionEntry>;
  /** What is unread in the signed-in accounts other than the active one. */
  elsewhere: number;
}

/** What is unread in each signed-in account, as the core counts it. */
export function useAttention(): Attention {
  const backend = useBackend();
  const [attention, setAttention] = useState<Attention>({ accounts: new Map(), elsewhere: 0 });
  useEffect(() => {
    const show = ({ accounts, elsewhere }: AccountAttention) =>
      setAttention({ accounts: new Map(accounts.map((entry) => [entry.accountIdHex, entry])), elsewhere });
    return followSubscription<AccountAttention>(backend, (channel) => backend.commands.openAccountAttention(channel), {
      onSnapshot: show,
      onUpdate: show,
    });
  }, [backend]);
  return attention;
}
