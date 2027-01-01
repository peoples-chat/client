// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/ImportIdentityViewModel.swift; that a setup
// goes on after a restart: whitenoise-mac/whitenoise-mac/Features/Onboarding/OnboardingCoordinator.swift
// The sign-in as the app keeps it: longer than its screen. MDK keeps the setup over a restart, and the core chooses the
// setup that is shown (core/crates/domain/src/session/root/): this follows its choice.
import type { SessionState } from "../../../app/session";
import type { AccountItem, Backend, SignInOutcome, SignInQuestion } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { type AccountSetup, createAccountSetup } from "./accountSetup";

export type { SignInQuestion };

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

const signedIn = ({ label, accountIdHex }: AccountItem): SignedIn => ({
  accountRef: label,
  accountIdHex,
  signedOut: false,
});

export function createSignIn({ backend, linksDevices = false, onSetupFinished }: SignInOptions) {
  const { commands } = backend;
  let setup: AccountSetup | null = null;
  const listeners = new Set<() => void>();

  function replace(next: AccountSetup | null) {
    if (next === setup) return;
    setup?.suspend();
    setup = next;
    for (const listener of [...listeners]) listener();
  }

  /** The setup the core shows. The same account's stays, unless it was cancelled: then the sign-in began it again. */
  function show({ setup: shown }: Pick<SessionState, "setup">) {
    if (!shown) return replace(null);
    if (setup?.accountIdHex === shown.accountIdHex && !setup.state().cancelled) return;
    const { accountRef, accountIdHex, snapshot } = shown;
    replace(createAccountSetup({ backend, account: { accountRef, accountIdHex }, snapshot, linksDevices }));
  }
  /** What the app shows, once it follows it. */
  let session: { state(): Pick<SessionState, "setup">; closeSetup(): Promise<boolean> } | null = null;

  return {
    linksDevices,
    setup: () => setup,
    /** Follows the setup the app's session shows, until the returned function is called. */
    follow(followed: NonNullable<typeof session> & { subscribe(listener: () => void): () => void }) {
      session = followed;
      let last = followed.state().setup;
      show(followed.state());
      const stop = followed.subscribe(() => {
        const { setup: next } = followed.state();
        if (next === last) return;
        last = next;
        show(followed.state());
      });
      return () => {
        stop();
        if (session === followed) session = null;
      };
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /**
     * Signs in with the private key `nsec`, as the core wrote it (`classifyKeyInput`, `openProtectedKey`). Throws what
     * `unwrap` throws. `ask` answers whether the user wants to go on, when the core asks.
     */
    async importKey(nsec: string, ask: (question: SignInQuestion) => Promise<boolean>): Promise<ImportResult> {
      let answer: SignInQuestion | null = null;
      for (;;) {
        const outcome: SignInOutcome = await unwrap(commands.signIn(nsec, answer));
        if (outcome.type === "begun") {
          const { account, snapshot } = outcome.begun;
          if (!snapshot) return signedIn(account);
          // The core shows its setup: it is here at once, before its view comes.
          if (setup?.accountIdHex !== account.accountIdHex || setup.state().cancelled) {
            const { label: accountRef, accountIdHex } = account;
            replace(createAccountSetup({ backend, account: { accountRef, accountIdHex }, snapshot, linksDevices }));
          }
          return null;
        }
        if (outcome.type === "recovered") return signedIn(outcome.signedIn.account);
        if (!(await ask(outcome.question))) return null;
        answer = outcome.question;
      }
    },

    /** Opens the chats with `enter`, which has the core open the account: it is not held back any more. */
    async openChats(enter: (account: SignedIn) => Promise<void>): Promise<boolean> {
      const opened = setup;
      if (!opened) return false;
      return opened.finish(async () => {
        await enter({ accountRef: opened.accountRef, accountIdHex: opened.accountIdHex, signedOut: false });
        onSetupFinished?.(opened.accountIdHex);
      });
    },

    /** Leaves the setup's screen once it was cancelled. */
    async close() {
      await session?.closeSetup().catch(() => {});
    },
  };
}

export type SignIn = ReturnType<typeof createSignIn>;
