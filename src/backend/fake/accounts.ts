// SPDX-License-Identifier: AGPL-3.0-only
// The accounts, as core/crates/domain/src/identity/accounts/ keeps them. Where the app goes next is decided by the same rules.
import type {
  AccountAttention,
  AccountAttentionState,
  AccountItem,
  AccountList,
  AccountNext,
  AccountScopeInfo,
} from "../backend";
import type { FakeContext } from "./context";
import { fakePeople } from "./fixtures";
import type { FakeSubscriptionState } from "./subscriptions";

export interface FakeAccounts {
  /** Replaces the accounts and tells the listeners. Everybody in `fakePeople` has one at first; `[]` is a new install. */
  setAccounts(accounts: AccountItem[]): void;
  /** Changes one account and tells the listeners. */
  changeAccount(accountIdHex: string, change: Partial<AccountItem>): void;
  /** Another device unlinks this one, as MDK would hear of it. */
  unlinkAccount(accountIdHex: string): void;
  /** What an account has unread, for whoever asks for the accounts' attention from now on. */
  setAccountUnread(accountIdHex: string, unreadCount: number): void;
}

export interface FakeAccountState extends FakeAccounts {
  list(): AccountList;
  /** The account with that label, hex id or `npub`. */
  find(accountRef: string): AccountItem | undefined;
  unreadOf(accountIdHex: string): number;
  add(account: AccountItem): void;
  change(accountIdHex: string, change: Partial<AccountItem>): void;
  /** Tells the listeners that it and its data are gone, as `accountRemoved`. */
  remove(accountIdHex: string): void;
  /** Tells the listeners. */
  announce(): void;
  /** Makes it the active account and tells the listeners. */
  enter(accountIdHex: string): AccountScopeInfo;
  /** Where the app goes after an account was signed out or removed. Tells the listeners. */
  finish(): AccountNext;
}

const names = ["Ava Lind", "Bo Marsh", "Cleo Hart", "Dani Roe", "Eli Stone"];

/**
 * What is unread in each account, with what the core counts of it (core/crates/domain/src/identity/accounts/attention.rs):
 * a row's count, and the sum of those of the accounts other than the active one.
 */
export function fakeAttention(
  states: { accountIdHex: string; state: AccountAttentionState }[],
  activeAccountIdHex: string | null,
  applicationBadgeCount: number | null,
): AccountAttention {
  const accounts = states.map(({ accountIdHex, state }) => ({
    accountIdHex,
    state,
    rowCount: state.type === "ready" && state.hasUnread ? Math.max(state.unreadCount, 1) : null,
  }));
  const elsewhere = accounts
    .filter(({ accountIdHex }) => accountIdHex.toLowerCase() !== activeAccountIdHex?.toLowerCase())
    .reduce((sum, { rowCount }) => sum + (rowCount ?? 0), 0);
  return { accounts, applicationBadgeCount, elsewhere };
}

/** An account as it is listed, signed in. */
export function fakeAccount(accountIdHex: string, npub: string, displayName: string | null): AccountItem {
  return {
    label: accountIdHex,
    accountIdHex,
    npub,
    displayName,
    pictureUrl: null,
    localSigning: true,
    externalSigning: false,
    signedOut: false,
    running: true,
    unlinked: false,
    keyMissing: false,
  };
}

export function createFakeAccounts(emit: FakeContext["emit"], subscriptions: FakeSubscriptionState): FakeAccountState {
  let accounts = fakePeople.map((person, index) => fakeAccount(person.accountIdHex, person.npub, names[index] ?? null));
  let revision = 1;
  const unread = new Map<string, number>();

  const install = (next: AccountItem[]) => {
    accounts = next;
    revision += 1;
  };
  const changed = () => emit("accountsChanged", { list: state.list() });

  const state: FakeAccountState = {
    list: () => ({ revision: String(revision), accounts: accounts.map((account) => ({ ...account })) }),
    find(accountRef) {
      const id = accountRef.toLowerCase();
      return accounts.find((a) => a.label === accountRef || a.accountIdHex === id || a.npub === accountRef);
    },
    add(account) {
      install([...accounts, account]);
    },
    change(accountIdHex, change) {
      install(accounts.map((account) => (account.accountIdHex === accountIdHex ? { ...account, ...change } : account)));
    },
    remove(accountIdHex) {
      const gone = accounts.find((account) => account.accountIdHex === accountIdHex);
      install(accounts.filter((account) => account.accountIdHex !== accountIdHex));
      if (gone) emit("accountRemoved", { label: gone.label, accountIdHex });
    },
    announce: changed,
    enter(accountIdHex) {
      const scope = subscriptions.activate(accountIdHex);
      changed();
      emit("accountScopeChanged", { scope });
      return scope;
    },
    finish() {
      changed();
      const signedIn = accounts.filter((account) => !account.signedOut);
      const active = subscriptions.active();
      if (signedIn.some((account) => account.accountIdHex === active?.accountIdHex)) return { type: "stay" };
      // The next account is the front end's choice, also when one is left.
      subscriptions.deactivate();
      emit("accountScopeChanged", { scope: null });
      return signedIn.length > 0 ? { type: "choose" } : { type: "onboarding" };
    },
    setAccounts(next) {
      install(next);
      changed();
    },
    changeAccount(accountIdHex, change) {
      state.change(accountIdHex, change);
      changed();
    },
    unreadOf: (accountIdHex) => unread.get(accountIdHex) ?? 0,
    setAccountUnread(accountIdHex, unreadCount) {
      unread.set(accountIdHex, unreadCount);
    },
    unlinkAccount(accountIdHex) {
      state.change(accountIdHex, { signedOut: true, running: false, unlinked: true });
    },
  };
  return state;
}
