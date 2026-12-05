// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/OnboardingRecoveryPresentation.swift,
// OnboardingRecoverySection.swift (what its actions do) and whitenoise-ios/whitenoise-ios/Core/AppState.swift
// (recoverOnboardingSetup, removeOnboardingRecoveryAccount)
// The profiles on this device that cannot be opened: their setup cannot be read, or they need their key again.
import type { AccountItem, Backend, UserProfile } from "../../../backend/backend";
import { hasCode, unwrap } from "../../../backend/call";
import { displayName } from "../sanitize";

/** A profile as it is shown before it is signed in. */
export interface RecoveryProfile {
  account: AccountItem;
  /** What its owner published, as far as it is known here. Never the account's label. */
  name: string | null;
  address: string | null;
}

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

/** A NIP-05 address. `null` for one that cannot be shown for what it is. */
export function profileAddress(raw: string | null | undefined): string | null {
  const text = raw?.trim().toLowerCase() ?? "";
  if (new TextEncoder().encode(text).length > 254) return null;
  return /^[a-z0-9._-]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(text) ? text : null;
}

/** Also one that was reset just now and could not be listed again since. */
export function readyProfiles(accounts: AccountItem[], reset: AccountItem[], heldBack: ReadonlySet<string>): AccountItem[] {
  const listed = new Set(accounts.map(({ accountIdHex }) => accountIdHex));
  return [...accounts, ...reset.filter(({ accountIdHex }) => !listed.has(accountIdHex))].filter(
    ({ localSigning, signedOut, accountIdHex }) => localSigning && signedOut && !heldBack.has(accountIdHex),
  );
}

export interface RecoveryOptions {
  backend: Backend;
  /** Whether it is the account whose chats are open. */
  isActive?: (account: AccountItem) => boolean;
  /** Reads the app's accounts again after a change. */
  refresh?: () => Promise<void>;
}

export function createRecovery({ backend, isActive = () => false, refresh = async () => {} }: RecoveryOptions) {
  const { commands } = backend;
  let state: RecoveryState = { status: "loading", broken: [], ready: [], running: null, failure: null };
  const listeners = new Set<() => void>();
  /** Reset in this session. */
  let reset: AccountItem[] = [];
  /** Reset to be removed, and still here: the user can remove them again. */
  const toRemove = new Set<string>();
  let loads = 0;

  function set(change: Partial<RecoveryState>) {
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener();
  }

  async function profilesOf(accounts: AccountItem[]): Promise<Map<string, UserProfile | null>> {
    if (accounts.length === 0) return new Map();
    // Names are not worth a failure.
    const answer = await unwrap(commands.cachedIdentities(accounts.slice(0, 100).map((it) => it.accountIdHex))).catch(() => []);
    return new Map(answer.map(({ requestedId, profile }) => [requestedId, profile]));
  }

  /** What cannot be read changes nothing. */
  async function load(): Promise<void> {
    loads += 1;
    const own = loads;
    try {
      const [{ accounts }, listed] = await Promise.all([
        unwrap(commands.listAccounts()),
        unwrap(commands.listOnboarding()),
      ]);
      const unread = new Set(listed.filter((it) => it.state.type === "recoveryRequired").map((it) => it.accountIdHex));
      const heldBack = new Set([...listed.map((it) => it.accountIdHex), ...toRemove]);
      const broken = accounts.filter(({ accountIdHex }) => unread.has(accountIdHex) || toRemove.has(accountIdHex));
      const ready = readyProfiles(accounts, reset, heldBack);
      const profiles = await profilesOf([...broken, ...ready]);
      if (own !== loads) return;
      const shown = (account: AccountItem): RecoveryProfile => {
        const profile = profiles.get(account.accountIdHex);
        return {
          account,
          name: displayName(profile?.displayName ?? "") ?? displayName(profile?.name ?? ""),
          address: profileAddress(profile?.nip05),
        };
      };
      // The card an action was started on stays as it is until that is done.
      if (state.running) return;
      set({ status: "ready", broken: broken.map(shown), ready: ready.map(shown) });
    } catch {
      if (own === loads && !state.running) set({ status: "ready" });
    }
  }

  async function recover(account: AccountItem) {
    if (!toRemove.delete(account.accountIdHex)) await unwrap(commands.recoverOnboarding(account.accountIdHex, true));
    reset = [
      ...reset.filter(({ accountIdHex }) => accountIdHex !== account.accountIdHex),
      { ...account, signedOut: true, running: false },
    ];
  }

  /**
   * A signed-in account is reset first: that signs it out on this device only. Removed at once, it would leave its chats and
   * take its KeyPackages back, and the user was told that nothing published changes.
   */
  async function remove(account: AccountItem) {
    const { accountIdHex } = account;
    if (!account.localSigning || isActive(account)) throw new Error("The account is in use.");
    if (!toRemove.has(accountIdHex)) {
      if (!(await unwrap(commands.onboardingRecoveryRequired(accountIdHex)))) throw new Refused();
      if (!account.signedOut) {
        await unwrap(commands.recoverOnboarding(accountIdHex, true));
        toRemove.add(accountIdHex);
      }
    }
    const { removed } = await unwrap(commands.removeAccount(accountIdHex));
    if (!removed) throw new Error("The account is still here.");
    toRemove.delete(accountIdHex);
    reset = reset.filter((it) => it.accountIdHex !== accountIdHex);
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
        await (action === "recover" ? recover(account) : remove(account));
      } catch (error) {
        failed = error instanceof Refused || hasCode(error, "OnboardingActionUnavailable") ? "refused" : "yes";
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

/** The setup can be read again. */
class Refused extends Error {}

export type Recovery = ReturnType<typeof createRecovery>;
