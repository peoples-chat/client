// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/OnboardingRecoveryPresentation.swift,
// OnboardingRecoverySection.swift (what its actions do) and whitenoise-ios/whitenoise-ios/Core/AppState.swift
// (recoverOnboardingSetup, removeOnboardingRecoveryAccount)
// The profiles on this device that cannot be opened: their setup cannot be read, or they need their key again. Which they
// are, and what a reset or a removal takes, is the core's (`recoveryProfiles`); the page shows them and runs one at a time.
import type { AccountItem, Backend, RecoveryProfile } from "../../../backend/backend";
import { hasCode, unwrap } from "../../../backend/call";

export type { RecoveryProfile };

export type RecoveryAction = "recover" | "remove";

export interface RecoveryState {
  status: "loading" | "ready";
  /** Their setup cannot be read. */
  broken: RecoveryProfile[];
  /** They only need their key. */
  ready: RecoveryProfile[];
  running: { action: RecoveryAction; accountIdHex: string } | null;
  failure: { action: RecoveryAction; accountIdHex: string } | null;
}

export interface RecoveryOptions {
  backend: Backend;
  /** Reads the app's accounts again after a change. */
  refresh?: () => Promise<void>;
}

export function createRecovery({ backend, refresh = async () => {} }: RecoveryOptions) {
  const { commands } = backend;
  let state: RecoveryState = { status: "loading", broken: [], ready: [], running: null, failure: null };
  const listeners = new Set<() => void>();
  let loads = 0;

  function set(change: Partial<RecoveryState>) {
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener();
  }

  /** What cannot be read changes nothing. */
  async function load(): Promise<void> {
    loads += 1;
    const own = loads;
    try {
      const { broken, ready } = await unwrap(commands.recoveryProfiles());
      // The card an action was started on stays as it is until that is done.
      if (own !== loads || state.running) return;
      set({ status: "ready", broken, ready });
    } catch {
      if (own === loads && !state.running) set({ status: "ready" });
    }
  }

  return {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    load,
    hasProfiles: () => state.broken.length > 0 || state.ready.length > 0,

    /** One at a time. Whether it was done. */
    async run(action: RecoveryAction, account: AccountItem): Promise<boolean> {
      if (state.running) return false;
      const { accountIdHex } = account;
      set({ running: { action, accountIdHex }, failure: null });
      let failed: "no" | "yes" | "refused" = "no";
      try {
        await unwrap(action === "recover" ? commands.recoverProfile(accountIdHex) : commands.removeBrokenProfile(accountIdHex));
      } catch (error) {
        failed = hasCode(error, "OnboardingActionUnavailable") ? "refused" : "yes";
      }
      // It is done, also when the accounts cannot be read afterwards.
      await refresh().catch(() => {});
      set({ running: null });
      if (failed === "no") {
        const without = (profiles: RecoveryProfile[]) => profiles.filter((it) => it.account.accountIdHex !== accountIdHex);
        const profile = state.broken.find((it) => it.account.accountIdHex === accountIdHex);
        set({
          broken: without(state.broken),
          ready:
            action === "recover" && profile
              ? [...without(state.ready), { ...profile, account: { ...account, signedOut: true, running: false } }]
              : without(state.ready),
        });
      }
      await load();
      // What was refused was done elsewhere, unless it is still to do.
      const still = state.broken.some((it) => it.account.accountIdHex === accountIdHex);
      if (failed === "yes" || (failed === "refused" && still)) set({ failure: { action, accountIdHex } });
      return failed === "no";
    },
  };
}

export type Recovery = ReturnType<typeof createRecovery>;
