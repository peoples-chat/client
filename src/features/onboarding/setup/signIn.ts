// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/ImportIdentityViewModel.swift and
// whitenoise-ios/whitenoise-ios/Core/AppState.swift (refreshAccounts, as far as it knows of setups); that a setup goes on
// after a restart: whitenoise-mac/whitenoise-mac/Features/Onboarding/OnboardingCoordinator.swift
// The sign-in as the app keeps it: longer than its screen. MDK keeps the setup over a restart.
import type { Account, AccountsSource } from "../../../app/session";
import { type Backend, commandErrorOf } from "../../../backend/backend";
import { hasCode, unwrap } from "../../../backend/call";
import { type AccountSetup, createAccountSetup } from "./accountSetup";

export type SignInQuestion =
  /** An earlier sign-in stopped half way. Going on removes what is left of it. */
  | "recover"
  /** Another device unlinked this one. Going on deletes this device's copy of the account. */
  | "removeUnlinked";

/** An account that can be used at once: it has no setup to show. */
export interface SignedIn {
  accountRef: string;
  accountIdHex: string;
  signedOut: boolean;
}

/** `null`: the user chose not to, or the setup goes on in `setup()`. */
export type ImportResult = SignedIn | null;

export interface SignInOptions {
  backend: Backend;
  /** Whether devices can be linked after a setup. */
  linksDevices?: boolean;
  /** The chats of an account whose setup finished here were opened: this is its new device (`noteSetupFinished`). */
  onSetupFinished?: (accountIdHex: string) => void;
}

export function createSignIn({ backend, linksDevices = false, onSetupFinished }: SignInOptions) {
  const { commands } = backend;
  let setup: AccountSetup | null = null;
  /** The chats are being opened with the account of `setup`. */
  let opening = false;
  let accountsSource: AccountsSource | null = null;
  const listeners = new Set<() => void>();

  function replace(next: AccountSetup | null) {
    if (next === setup) return;
    setup?.suspend();
    setup = next;
    for (const listener of [...listeners]) listener();
  }

  /** As the app's source names it. */
  async function signedIn(accountIdHex: string): Promise<SignedIn> {
    const accounts = (await accountsSource?.load()) ?? [];
    const accountRef = accounts.find((it) => it.accountIdHex === accountIdHex)?.accountRef ?? accountIdHex;
    return { accountRef, accountIdHex, signedOut: false };
  }

  async function begin(nsec: string): Promise<ImportResult> {
    const { account, snapshot } = await unwrap(commands.beginOnboarding(nsec));
    const { accountIdHex } = account;
    if (!snapshot) return signedIn(accountIdHex);
    replace(
      createAccountSetup({ backend, account: { accountRef: accountIdHex, accountIdHex }, snapshot, linksDevices }),
    );
    return null;
  }

  async function removeUnlinked(accountRef: string) {
    const { accounts } = await unwrap(commands.listAccounts());
    const account = accounts.find((it) => it.label === accountRef || it.accountIdHex === accountRef);
    // It was signed in again meanwhile, and is not to be deleted.
    if (!account?.unlinked) throw new Error("The account is not unlinked.");
    const { removed } = await unwrap(commands.removeAccount(account.accountIdHex));
    if (!removed) throw new Error("The account is still here.");
  }

  /** What is listed decides which accounts can be used. */
  async function load(source: AccountsSource): Promise<Account[]> {
    const before = setup;
    const accounts = await source.load();
    const listed = await unwrap(commands.listOnboarding());
    const heldBack = new Set(listed.map(({ accountIdHex }) => accountIdHex));
    if (setup === before) {
      if (before) {
        // Removed, or not to be read any more: there is nothing to go on with. Any other failure says nothing about it.
        const snapshot = await unwrap(commands.onboardingSnapshot(before.accountIdHex)).catch((error: unknown) =>
          hasCode(error, "UnknownAccount", "OnboardingActionUnavailable") ? null : undefined,
        );
        if (snapshot) before.apply(snapshot);
        else if (snapshot === null && setup === before && before.state().running !== "cancel") replace(null);
      } else {
        for (const { accountIdHex, state } of listed) {
          const account = accounts.find((it) => it.accountIdHex === accountIdHex && !it.signedOut);
          if (state.type !== "unfinished" || !account) continue;
          const { accountRef } = account;
          replace(
            createAccountSetup({ backend, account: { accountRef, accountIdHex }, snapshot: state.snapshot, linksDevices }),
          );
          break;
        }
      }
    }
    // One that is finished is held back too, until the user opens the chats.
    const waiting = opening ? undefined : setup?.accountIdHex;
    return accounts.filter(({ accountIdHex }) => !heldBack.has(accountIdHex) && accountIdHex !== waiting);
  }

  return {
    linksDevices,
    setup: () => setup,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** The accounts of `source` that can be used: without those whose setup is not finished or cannot be read. */
    accounts(source: AccountsSource): AccountsSource {
      accountsSource = source;
      return { load: () => load(source) };
    },

    /**
     * Signs in with the private key `nsec`, as the core wrote it (`classifyKeyInput`, `openProtectedKey`). Throws what
     * `unwrap` throws. `ask` answers whether the user wants to go on.
     */
    async importKey(nsec: string, ask: (question: SignInQuestion) => Promise<boolean>): Promise<ImportResult> {
      try {
        return await begin(nsec);
      } catch (error) {
        const failure = commandErrorOf(error);
        if (failure?.code === "AccountUnlinked") {
          if (!(await ask("removeUnlinked"))) return null;
          await removeUnlinked(failure.accountRef);
          return begin(nsec);
        }
        if (failure?.code !== "AccountSetupRecoveryRequired") throw error;
        if (!(await ask("recover"))) return null;
        const { account } = await unwrap(commands.loginRecoveringIncompleteSetup(nsec, true));
        return signedIn(account.accountIdHex);
      }
    },

    /** Opens the chats with `enter`, which reads the accounts again: the account is not held back any more. */
    async openChats(enter: (account: SignedIn) => Promise<void>): Promise<boolean> {
      const opened = setup;
      if (!opened) return false;
      return opened.finish(async () => {
        const account = await signedIn(opened.accountIdHex);
        opening = true;
        try {
          await enter(account);
          if (setup === opened) replace(null);
          onSetupFinished?.(opened.accountIdHex);
        } finally {
          opening = false;
        }
      });
    },

    /** Leaves the setup's screen once it was cancelled. */
    close() {
      if (setup?.state().cancelled) replace(null);
    },
  };
}

export type SignIn = ReturnType<typeof createSignIn>;
