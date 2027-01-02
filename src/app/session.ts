// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/RootView.swift (RootPresentation),
// whitenoise-ios/whitenoise-ios/Core/RuntimeLifecycle.swift (bootstrap and resume, as the app's phases see them) and
// whitenoise-ios/whitenoise-ios/Core/AccountStore.swift
// Where the user is in the app as a whole: starting, not signed in, choosing a profile, in the chats, or failed. The
// core decides it (core/crates/domain/src/session/root/); the page shows its newest view and sends what the user does.
import type {
  Backend,
  RootCommand,
  RootPhase,
  RootPresentation,
  RootProfiles,
  RootSetup,
  RootView,
} from "../backend/backend";
import { unwrap } from "../backend/call";
import { handedOver } from "../backend/deviceSettings";

export type { RootPresentation };

export interface Account {
  /** What commands name the account by. */
  accountRef: string;
  accountIdHex: string;
  displayName: string;
  /** The address the profile names for its picture. Only Rust fetches from it. */
  pictureUrl?: string | null;
  signedOut: boolean;
  /** Signed out because its private key is not on this device: only signing in with the key brings it back. */
  keyMissing?: boolean;
}

export type Phase = RootPhase;

export interface SessionState {
  phase: Phase;
  presentation: RootPresentation;
  accounts: Account[];
  activeAccountRef: string | null;
  /** The account whose setup the sign-in shows, as it was when it was chosen. */
  setup: RootSetup | null;
  /** What the settings show of the accounts, by their refs: which, in what order, and marked how. */
  profiles: RootProfiles;
}

export interface SessionOptions {
  backend: Backend;
  /**
   * What comes before the core reads anything. At first what the web view kept is handed over: an earlier sign-up and
   * the remembered account are the core's by then.
   */
  prepare?: () => Promise<void>;
  onActiveAccount?: (accountRef: string | null) => void;
}

const starting: SessionState = {
  phase: { kind: "bootstrapping" },
  presentation: "bootstrap",
  accounts: [],
  activeAccountRef: null,
  setup: null,
  profiles: { signedIn: [], others: [], keyMissing: [] },
};

export function createSession({
  backend,
  prepare = () => handedOver(backend.commands),
  onActiveAccount,
}: SessionOptions) {
  let state = starting;
  /** The version of the view shown: an older one that comes later changes nothing. */
  let version = -1n;
  const listeners = new Set<() => void>();
  /** Changes with `start` and stop: an ended run changes nothing any more. */
  let run = 0;
  /** Whether the core answered `openRoot`: until then a failure is the page's own, and Retry asks again. */
  let opened = false;

  function set(next: SessionState) {
    const before = state.activeAccountRef;
    state = next;
    if (state.activeAccountRef !== before) onActiveAccount?.(state.activeAccountRef);
    for (const listener of [...listeners]) listener();
  }

  function show(view: RootView) {
    const next = BigInt(view.version);
    if (next <= version) return;
    version = next;
    const { phase, presentation, accounts, activeAccountRef, setup, profiles } = view;
    set({ phase, presentation, accounts, activeAccountRef, setup, profiles });
  }

  async function open(current: () => boolean) {
    await prepare();
    if (!current()) return;
    const view = await backend.commands.openRoot();
    if (!current()) return;
    opened = true;
    show(view);
  }

  function begin(current: () => boolean) {
    open(current).catch(() => {
      // The core could not be asked: Retry asks again.
      const phase: Phase = { kind: "failed", error: { code: "runtimeUnavailable" }, retrying: false };
      if (current()) set({ ...state, phase, presentation: "failed" });
    });
  }

  /** What the user does. Throws when the core could not do it; the screens stay. */
  async function send(command: RootCommand): Promise<boolean> {
    const { done, view } = await unwrap(backend.commands.sendRoot(command));
    show(view);
    return done;
  }

  let current = () => false;

  return {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** Follows the core until the returned function is called. */
    start() {
      run += 1;
      const own = run;
      current = () => own === run;
      const live = current;
      const listening = backend.listen("rootChanged", ({ view }) => {
        if (live()) show(view);
      });
      listening.then(
        () => begin(live),
        () => begin(live),
      );
      return () => {
        if (live()) run += 1;
        listening.then(
          (stop) => stop(),
          () => {},
        );
      };
    },

    /** The user's Retry. */
    async retry() {
      if (!opened) {
        if (state.phase.kind !== "failed") return;
        // Busy until the core answers, as a retry the core runs is.
        set({ ...state, phase: { ...state.phase, retrying: true } });
        begin(current);
        return;
      }
      await send({ type: "retry" }).catch(() => {});
    },

    /** Reads the accounts again after something changed them. Throws when that fails; the screens stay. */
    async refreshAccounts() {
      await send({ type: "refresh" });
    },

    /** Whether `accountRef` is on this device and signed in. */
    canActivate: (accountRef: string) =>
      state.accounts.some((account) => account.accountRef === accountRef && !account.signedOut),

    /** Opens the account: only one on this device that is signed in. False when it is not. */
    setActiveAccount: (accountRef: string) => send({ type: "select", accountRef }),

    /** After signing out of the active account: the user chooses the next one, also after a restart. */
    async requestProfileSelection() {
      await send({ type: "chooseProfile" }).catch(() => {});
    },

    /**
     * Opens the chats of the account whose sign-up or setup finished here: it is read again, not held back, and active.
     * False when it could not be opened.
     */
    enter: (accountIdHex: string) => send({ type: "enter", accountIdHex }),

    /** Leaves the setup's screen once it was cancelled. */
    closeSetup: () => send({ type: "closeSetup" }),
  };
}

export type Session = ReturnType<typeof createSession>;
