// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/RootView.swift (RootPresentation),
// whitenoise-ios/whitenoise-ios/Core/RuntimeLifecycle.swift (bootstrap and resume, as the app's phases see them) and
// whitenoise-ios/whitenoise-ios/Core/AccountStore.swift
// Where the user is in the app as a whole: starting, not signed in, choosing a profile, in the chats, or failed.
import { type Backend, commandErrorOf, type RuntimeState } from "../backend/backend";
import { asRuntimeError } from "../runtime/runtimeError";

export interface Account {
  /** What commands name the account by. */
  accountRef: string;
  accountIdHex: string;
  displayName: string;
  signedOut: boolean;
}

/** Where the accounts come from. */
export interface AccountsSource {
  load(): Promise<Account[]>;
}

export type Phase =
  | { kind: "bootstrapping" }
  | { kind: "onboarding" }
  | { kind: "ready" }
  /** The failure stays on screen while a retry runs. */
  | { kind: "failed"; error: unknown; retrying: boolean };

export interface SessionState {
  phase: Phase;
  /** `null` when there is no source of accounts: then `ready` is always the chats. */
  accounts: Account[] | null;
  activeAccountRef: string | null;
}

export type RootPresentation = "bootstrap" | "onboarding" | "profileSelection" | "main" | "failed";

export function resolvePresentation({ phase, accounts, activeAccountRef }: SessionState): RootPresentation {
  switch (phase.kind) {
    case "bootstrapping":
      return "bootstrap";
    case "onboarding":
      return "onboarding";
    case "ready":
      return accounts && activeAccountRef === null ? "profileSelection" : "main";
    case "failed":
      return "failed";
  }
}

/** The pauses before the account list is read again after a transient failure, in milliseconds. */
export const retryDelays = [100, 200, 400, 800, 1600, 3200];

const transientCodes = [
  "runtimeBusy",
  "storageBusy",
  "keystoreUnavailable",
  "RuntimeBusy",
  "StorageBusy",
  "KeystoreUnavailable",
];

function isTransient(error: unknown): boolean {
  const code = asRuntimeError(error)?.code ?? commandErrorOf(error)?.code;
  return code !== undefined && transientCodes.includes(code);
}

export const activeAccountKey = "marmot.activeAccountRef";
export const profileSelectionKey = "marmot.chooseProfileAfterSignOut";

export type SessionStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** The device's storage; a window that refuses it still has a session, only not a remembered one. */
export function deviceStorage(): SessionStorage {
  const attempt = <Value,>(use: () => Value, fallback: Value) => {
    try {
      return use();
    } catch {
      return fallback;
    }
  };
  return {
    getItem: (key) => attempt(() => localStorage.getItem(key), null),
    setItem: (key, value) => attempt(() => localStorage.setItem(key, value), undefined),
    removeItem: (key) => attempt(() => localStorage.removeItem(key), undefined),
  };
}

export interface SessionOptions {
  backend: Backend;
  accounts?: AccountsSource;
  storage?: SessionStorage;
  sleep?: (milliseconds: number) => Promise<void>;
  onActiveAccount?: (accountRef: string | null) => void;
}

export function createSession({
  backend,
  accounts: source,
  storage = deviceStorage(),
  sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  onActiveAccount,
}: SessionOptions) {
  let state: SessionState = {
    phase: { kind: "bootstrapping" },
    accounts: source ? [] : null,
    activeAccountRef: null,
  };
  const listeners = new Set<() => void>();
  /** The stored choice, until the list of accounts says whether it still holds. */
  let remembered = storage.getItem(activeAccountKey);
  let prefersSelection = storage.getItem(profileSelectionKey) !== null;
  let runtimePhase: RuntimeState["phase"] | null = null;
  /** The start of the runtime whose accounts are loaded or being loaded. */
  let generation: number | null = null;
  /**
   * Every load has its own, and the runtime's stop or failure ends it. A late answer to an older one is dropped, a
   * refresh's too.
   */
  let work = 0;
  /** The questions to the source are numbered: how many were asked, and the newest whose answer was taken. */
  let asked = 0;
  let answered = 0;
  /** Changes with `start` and stop: an ended run changes nothing any more. */
  let run = 0;

  function set(change: Partial<SessionState>) {
    const before = state.activeAccountRef;
    state = { ...state, ...change };
    if (state.activeAccountRef !== before) onActiveAccount?.(state.activeAccountRef);
    for (const listener of [...listeners]) listener();
  }

  function dropLoad() {
    work += 1;
    generation = null;
  }

  function fail(error: unknown) {
    dropLoad();
    set({ phase: { kind: "failed", error, retrying: false } });
  }

  function remember(accountRef: string | null) {
    remembered = accountRef;
    if (accountRef === null) {
      storage.removeItem(activeAccountKey);
    } else {
      prefersSelection = false;
      storage.removeItem(profileSelectionKey);
      storage.setItem(activeAccountKey, accountRef);
    }
  }

  /** Whether the app is on its way in: a cold start or the user's Retry. */
  const entering = () => state.phase.kind === "bootstrapping" || state.phase.kind === "failed";

  function adoptAccounts(accounts: Account[]) {
    const signedIn = accounts.filter((account) => !account.signedOut);
    const wanted = state.activeAccountRef ?? (entering() ? remembered : null);
    const kept = signedIn.find((account) => account.accountRef === wanted);
    // Only on the way in is the first one a substitute, unless the user is to choose. Later the user always chooses: they
    // must not find themselves in another identity than the one they were in.
    const substitute = entering() && !prefersSelection ? signedIn[0] : undefined;
    const active = (kept ?? substitute)?.accountRef ?? null;
    remember(active);
    set({ accounts, activeAccountRef: active, phase: { kind: signedIn.length > 0 ? "ready" : "onboarding" } });
  }

  /** One question to the source. Throws what it throws. */
  async function ask(): Promise<{ order: number; accounts: Account[] } | undefined> {
    asked += 1;
    const order = asked;
    const accounts = await source?.load();
    return accounts && { order, accounts };
  }

  async function read(current: () => boolean) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await ask();
      } catch (error) {
        const delay = retryDelays[attempt];
        if (!current() || delay === undefined || !isTransient(error)) throw error;
        await sleep(delay);
        if (!current()) return undefined;
      }
    }
  }

  async function load(of: number) {
    work += 1;
    const own = work;
    const current = () => own === work;
    generation = of;
    try {
      const answer = await read(current);
      if (!current()) return;
      if (!answer) {
        set({ phase: { kind: "ready" } });
      } else if (answer.order < answered && state.accounts) {
        // A refresh asked later and was answered first: its list is the newer one.
        adoptAccounts(state.accounts);
      } else {
        answered = answer.order;
        adoptAccounts(answer.accounts);
      }
    } catch (error) {
      if (current()) fail(error);
    }
  }

  function adopt(next: RuntimeState) {
    const before = runtimePhase;
    runtimePhase = next.phase;
    const { phase } = state;
    switch (next.phase) {
      case "running":
        // A failure waits for the user.
        if (phase.kind === "failed" && !phase.retrying) return;
        if (generation !== next.generation) void load(next.generation);
        return;
      case "failed":
        fail(next.error);
        return;
      case "starting":
        dropLoad();
        // Only a retry leaves the failed phase.
        if (phase.kind === "failed" && before === "failed") set({ phase: { ...phase, retrying: true } });
        return;
      default:
        // Closing for the background: the screens stay as they are, and the accounts are read again on the return.
        dropLoad();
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

    /** Follows the runtime until the returned function is called. */
    start() {
      run += 1;
      const own = run;
      const current = () => own === run;
      let heard = false;
      const begin = async () => {
        const stop = await backend.listen("runtimeStateChanged", ({ state: next }) => {
          if (!current()) return;
          heard = true;
          adopt(next);
        });
        return stop;
      };
      const listening = begin();
      const askRuntime = async () => {
        await listening;
        if (!current()) return;
        const now = await backend.commands.runtimeState();
        // An event is newer than the answer.
        if (current() && !heard) adopt(now);
      };
      askRuntime().catch((error: unknown) => {
        if (current() && !heard) fail(error);
      });
      return () => {
        if (current()) {
          run += 1;
          dropLoad();
        }
        listening.then(
          (stop) => stop(),
          () => {},
        );
      };
    },

    /** The user's Retry. One at a time. */
    async retry() {
      const { phase } = state;
      if (phase.kind !== "failed" || phase.retrying) return;
      set({ phase: { ...phase, retrying: true } });
      const own = run;
      // The runtime's own events can end the retry before the answer comes.
      const open = () => own === run && state.phase.kind === "failed" && state.phase.retrying;
      try {
        const answer = await backend.commands.startRuntime();
        if (!open()) return;
        if (answer.status === "error") fail(answer.error);
        else adopt(answer.data);
      } catch (error) {
        if (open()) fail(error);
      }
    },

    /**
     * Reads the accounts again after something changed them. Throws when that fails; the screens stay. It does not end
     * the start or a failure, and an answer that came too late changes nothing.
     */
    async refreshAccounts() {
      const own = work;
      const answer = await ask();
      if (!answer || own !== work || answer.order < answered) return;
      if (state.phase.kind === "failed" && !state.phase.retrying) return;
      answered = answer.order;
      // The load of the start or the retry decides where they lead.
      if (entering()) set({ accounts: answer.accounts });
      else adoptAccounts(answer.accounts);
    },

    /** Whether `accountRef` is on this device and signed in. */
    canActivate: (accountRef: string) =>
      state.accounts?.some((account) => account.accountRef === accountRef && !account.signedOut) ?? false,

    setActiveAccount(accountRef: string) {
      remember(accountRef);
      set({ activeAccountRef: accountRef });
    },

    /** After signing out of the active account: the user chooses the next one, also after a restart. */
    requestProfileSelection() {
      prefersSelection = true;
      storage.setItem(profileSelectionKey, "true");
      remember(null);
      set({ activeAccountRef: null });
    },
  };
}

export type Session = ReturnType<typeof createSession>;
