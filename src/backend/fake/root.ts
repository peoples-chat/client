// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/RootView.swift (RootPresentation),
// whitenoise-ios/whitenoise-ios/Core/RuntimeLifecycle.swift, whitenoise-ios/whitenoise-ios/Core/AccountStore.swift and
// whitenoise-mac/whitenoise-mac/Core/AccountExit.swift (leaveSignedOutAccount)
// The fake's copy of the core's root (core/crates/domain/src/session/root/): the same phases, holds and choices,
// through the fake's own commands, so that a test holds, fails and counts each.
import type {
  AccountItem,
  AccountList,
  Commands,
  OpenError,
  RootAccount,
  RootCommand,
  RootPhase,
  RootPresentation,
  RootProfiles,
  RootSetup,
  RootView,
  RuntimeState,
  SetupRunning,
} from "../backend";
import { commandErrorOf } from "../backend";
import type { FakeContext } from "./context";
import type { FakeRuntime } from "./runtime";

/** The pauses before the accounts are read again after a transient failure, in milliseconds. */
export const fakeRetryDelays = [100, 200, 400, 800, 1600, 3200];

/** The choice kept for the next start, as the core's settings.json keeps it. */
export interface FakeSessionChoice {
  activeAccountRef: string | null;
  chooseProfile: boolean;
}

/** Where the choice is kept: in memory at first, in the web view's storage in the browser build (fromUrl.ts). */
export interface FakeChoiceFile {
  choice: FakeSessionChoice;
}

const storedChoiceKey = "fake.sessionChoice";

/** The choice in the web view's storage: it lasts over a reload, as the core's file does over a restart. */
export function storedChoice(storage: Storage): FakeChoiceFile {
  return {
    get choice() {
      try {
        const kept: unknown = JSON.parse(storage.getItem(storedChoiceKey) ?? "null");
        if (typeof kept === "object" && kept !== null && "chooseProfile" in kept) return kept as FakeSessionChoice;
      } catch {
        // What cannot be read is nothing.
      }
      return { activeAccountRef: null, chooseProfile: false };
    },
    set choice(choice: FakeSessionChoice) {
      // Nothing chosen is nothing kept: an erase leaves the web view's storage empty.
      if (choice.activeAccountRef === null && !choice.chooseProfile) storage.removeItem(storedChoiceKey);
      else storage.setItem(storedChoiceKey, JSON.stringify(choice));
    },
  };
}

/** What the root asks of a setup: whether its cancellation runs, and whether it was cancelled (accountSetup.ts). */
export interface FakeSetupMachines {
  find?(accountIdHex: string): { running: SetupRunning | null; cancelled: boolean } | undefined;
}

interface Read {
  list: AccountList;
  held: string[];
  setup: RootSetup | null;
  setups: number;
  selects: number;
}

type Failure = { failed: OpenError };

const transient = [
  ...["runtimeBusy", "storageBusy", "keystoreUnavailable"],
  ...["RuntimeBusy", "StorageBusy", "KeystoreUnavailable"],
];

function errorOf(error: unknown): OpenError {
  return commandErrorOf(error) ?? { code: "runtimeUnavailable" };
}

/** A long key with its middle left out, as the core shortens it. */
const short = (key: string) => (key.length > 17 ? `${key.slice(0, 8)}…${key.slice(-6)}` : key);

const same = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();

/** As core/crates/domain/src/session/root/profiles.rs: which profiles the settings show, in what order, marked how. */
export function fakeProfilesOf(list: readonly AccountItem[], active: string | null): RootProfiles {
  const signedIn = list.filter((item) => !item.signedOut);
  const others = signedIn.filter((item) => item.label !== active);
  const keyMissing = list.filter((item) => item.signedOut && item.keyMissing && !item.unlinked).map((item) => item.label);
  return {
    signedIn: [...signedIn.filter((item) => item.label === active), ...others].map((item) => ({
      accountRef: item.label,
      mark: item.label === active ? "active" : item.localSigning ? null : "readOnly",
    })),
    others: [...others.map((item) => item.label), ...keyMissing],
    keyMissing,
  };
}

export function createFakeRoot(
  emit: FakeContext["emit"],
  commands: () => Commands,
  machines: FakeSetupMachines,
  runtime: FakeRuntime,
  file: FakeChoiceFile = { choice: { activeAccountRef: null, chooseProfile: false } },
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
) {
  let opened = false;
  let phase: RootPhase = { kind: "bootstrapping" };
  let accounts: RootAccount[] = [];
  let active: string | null = null;
  let setup: RootSetup | null = null;
  let setups = 0;
  let entering: string | null = null;
  let selects = 0;
  let choice: FakeSessionChoice = { activeAccountRef: null, chooseProfile: false };
  let runtimePhase: RuntimeState["phase"] | null = null;
  let generation: number | null = null;
  let work = 0;
  let heardRevision: bigint | null = null;
  /** The newest list read or told, all of it: the profiles are of it. */
  let latest: AccountList | null = null;
  const followers = new Set<() => void>();
  let version = 0;
  let reading: Promise<unknown> = Promise.resolve();
  let retrying = false;

  const enteringApp = () => phase.kind === "bootstrapping" || phase.kind === "failed";

  function view(): RootView {
    const presentation: RootPresentation =
      phase.kind === "bootstrapping"
        ? "bootstrap"
        : phase.kind === "ready"
          ? active === null
            ? "profileSelection"
            : "main"
          : phase.kind;
    const profiles = latest ? fakeProfilesOf(latest.accounts, active) : { signedIn: [], others: [], keyMissing: [] };
    return { version: String(version), phase, presentation, accounts, activeAccountRef: active, setup, profiles };
  }

  function changed() {
    version += 1;
    emit("rootChanged", { view: view() });
    for (const follower of [...followers]) follower();
  }

  /** Keeps `list` when it is not older than the one kept. True when it changed what is kept. */
  function keepLatest(list: AccountList): boolean {
    if (latest && BigInt(list.revision) < BigInt(latest.revision)) return false;
    if (JSON.stringify(list) === JSON.stringify(latest)) return false;
    latest = list;
    return true;
  }

  function remember(accountRef: string | null) {
    if (accountRef !== null) choice = { ...choice, chooseProfile: false };
    choice = { ...choice, activeAccountRef: accountRef };
    file.choice = choice;
  }

  function dropLoad() {
    work += 1;
    generation = null;
  }

  function fail(own: number | null, error: OpenError) {
    if (own !== null && own !== work) return;
    dropLoad();
    phase = { kind: "failed", error, retrying: false };
    changed();
  }

  /** One read at a time: a later one is the newer. */
  function oneAtATime<T>(run: () => Promise<T>): Promise<T> {
    const next = reading.then(run, run);
    reading = next.catch(() => {});
    return next;
  }

  async function read(): Promise<Read | Failure> {
    const before = { setups, selects, shown: setup };
    const all = commands();
    try {
      const list = await all.listAccounts();
      if (list.status === "error") return { failed: list.error };
      const signingUp = await all.restoreSignUp();
      if (signingUp.status === "error") return { failed: signingUp.error };
      const listed = await all.listOnboarding();
      if (listed.status === "error") return { failed: listed.error };
      let chosen: RootSetup | null = null;
      if (before.shown) {
        const id = before.shown.accountIdHex;
        const cancelling = machines.find?.(id)?.running === "cancel";
        const refreshed = await all.refreshAccountSetup(id).catch((error: unknown) => ({
          status: "error" as const,
          error: errorOf(error),
        }));
        const gone =
          refreshed.status === "ok"
            ? refreshed.data === null
            : ["UnknownAccount", "OnboardingActionUnavailable"].includes(refreshed.error.code);
        chosen = gone && !cancelling ? null : before.shown;
      } else {
        for (const item of listed.data) {
          if (item.state.type !== "unfinished") continue;
          const account = list.data.accounts.find((it) => it.accountIdHex === item.accountIdHex && !it.signedOut);
          if (!account) continue;
          chosen = { accountRef: account.label, accountIdHex: item.accountIdHex, snapshot: item.state.snapshot };
          break;
        }
      }
      const held = listed.data.map((item) => item.accountIdHex);
      if (signingUp.data.held) held.push(signingUp.data.held);
      return { list: list.data, held, setup: chosen, setups: before.setups, selects: before.selects };
    } catch (error) {
      return { failed: errorOf(error) };
    }
  }

  function adoptAccounts(next: RootAccount[]) {
    const signedIn = next.filter((account) => !account.signedOut);
    const wanted = active ?? (enteringApp() ? choice.activeAccountRef : null);
    const kept = signedIn.find((account) => account.accountRef === wanted);
    const substitute = enteringApp() && !choice.chooseProfile ? signedIn[0] : undefined;
    const chosen = (kept ?? substitute)?.accountRef ?? null;
    phase = { kind: signedIn.length > 0 ? "ready" : "onboarding" };
    remember(chosen);
    active = chosen;
    accounts = next;
  }

  function take(found: Read, onlyAccounts: boolean) {
    keepLatest(found.list);
    if (setups === found.setups) setup = found.setup;
    const waiting = entering === null ? (setup?.accountIdHex ?? null) : null;
    const held = (id: string) => found.held.some((it) => same(it, id)) || (waiting !== null && same(waiting, id));
    const next = found.list.accounts
      .filter((item) => !held(item.accountIdHex))
      .map(
        (item): RootAccount => ({
          accountRef: item.label,
          accountIdHex: item.accountIdHex,
          displayName: item.displayName?.trim() || (item.npub ? short(item.npub) : ""),
          pictureUrl: item.pictureUrl,
          signedOut: item.signedOut,
          keyMissing: item.signedOut && item.keyMissing && !item.unlinked,
        }),
      );
    if (onlyAccounts) accounts = next;
    // The user chose an account after it was read: the list from before does not undo that.
    else if (selects !== found.selects) adoptAccounts(accounts);
    else adoptAccounts(next);
    changed();
  }

  async function load(own: number) {
    await oneAtATime(async () => {
      for (let attempt = 0; ; attempt += 1) {
        if (own !== work) return;
        const found = await read();
        if (!("failed" in found)) {
          if (own === work) take(found, false);
          return;
        }
        const delay = fakeRetryDelays[attempt];
        const retried = delay !== undefined && transient.includes(found.failed.code) && own === work;
        if (!retried) return fail(own, found.failed);
        await sleep(delay);
      }
    });
  }

  function adopt(next: RuntimeState) {
    const before = runtimePhase;
    runtimePhase = next.phase;
    switch (next.phase) {
      case "running":
        // A failure waits for the user.
        if ((phase.kind === "failed" && !phase.retrying) || generation === next.generation) return;
        work += 1;
        generation = next.generation;
        void load(work);
        return;
      case "failed":
        fail(null, next.error ?? { code: "runtime" });
        return;
      case "starting":
        dropLoad();
        // Only a retry leaves the failed phase.
        if (phase.kind === "failed" && !phase.retrying && before === "failed") {
          phase = { ...phase, retrying: true };
          changed();
        }
        return;
      default:
        // Closing for the background: the screens stay as they are, and the accounts are read again on the return.
        dropLoad();
    }
  }

  async function refresh(): Promise<OpenError | null> {
    const own = work;
    const found = await oneAtATime(read);
    if ("failed" in found) return found.failed;
    const failed = phase.kind === "failed" && !phase.retrying;
    if (own === work && !failed) take(found, enteringApp());
    return null;
  }

  async function retry(): Promise<boolean> {
    if (retrying || phase.kind !== "failed" || phase.retrying) return false;
    retrying = true;
    phase = { ...phase, retrying: true };
    changed();
    try {
      const answer = await commands()
        .startRuntime()
        .catch((error: unknown) => ({ status: "error" as const, error: errorOf(error) }));
      // The runtime's own states can end the retry before the answer comes.
      if (phase.kind !== "failed" || !phase.retrying) return true;
      if (answer.status === "ok") adopt(answer.data);
      else fail(null, answer.error);
      return true;
    } finally {
      retrying = false;
    }
  }

  function select(accountRef: string): boolean {
    const signedIn = accounts.some((account) => account.accountRef === accountRef && !account.signedOut);
    if (signedIn) {
      selects += 1;
      active = accountRef;
      remember(accountRef);
    }
    changed();
    return signedIn;
  }

  async function enter(accountIdHex: string): Promise<{ done: boolean } | Failure> {
    entering = accountIdHex;
    changed();
    const failed = await refresh();
    const accountRef = accounts.find((account) => same(account.accountIdHex, accountIdHex))?.accountRef;
    const done = failed === null && accountRef !== undefined && select(accountRef);
    entering = null;
    if (done && setup !== null && same(setup.accountIdHex, accountIdHex)) {
      setup = null;
      setups += 1;
    }
    changed();
    return failed === null ? { done } : { failed };
  }

  return {
    file,
    /** Calls `follower` at each change, until the returned function is called. */
    follow(follower: () => void) {
      followers.add(follower);
      return () => void followers.delete(follower);
    },
    /** The active account's id in hex. */
    activeAccountId: () => accounts.find((account) => account.accountRef === active)?.accountIdHex ?? null,
    /** The core told of a new list: only what is gone or signed out is taken from it. */
    accountsChanged(list: AccountList) {
      if (!opened || enteringApp()) return;
      const revision = BigInt(list.revision);
      if (heardRevision !== null && revision < heardRevision) return;
      heardRevision = revision;
      const next = accounts.flatMap((account) => {
        const item = list.accounts.find((it) => same(it.accountIdHex, account.accountIdHex));
        if (!item) return [];
        return [item.signedOut && !account.signedOut ? { ...account, signedOut: true } : account];
      });
      if (next.length === accounts.length && next.every((account, index) => account === accounts[index])) {
        // A name or a picture changes nothing here but what the settings show.
        if (keepLatest(list)) changed();
        return;
      }
      keepLatest(list);
      const keeps = next.some((account) => !account.signedOut && account.accountRef === active);
      if (!keeps && active !== null) {
        active = null;
        remember(null);
      }
      accounts = next;
      phase = { kind: next.some((account) => !account.signedOut) ? "ready" : "onboarding" };
      changed();
    },
    runtimeChanged(state: RuntimeState) {
      if (opened) adopt(state);
    },
    setupBegun(nextSetup: RootSetup) {
      setups += 1;
      setup = nextSetup;
      changed();
    },
    /** What the web view kept (areas/settings.ts). */
    imported(change: Partial<FakeSessionChoice>) {
      file.choice = { ...file.choice, ...change };
    },
    forget() {
      choice = { activeAccountRef: null, chooseProfile: false };
      file.choice = choice;
      changed();
    },
    commands: {
      async openRoot() {
        if (!opened) {
          opened = true;
          choice = file.choice;
          adopt(runtime.state());
        }
        return view();
      },
      async sendRoot(command: RootCommand) {
        const answer = (done: boolean) => ({ status: "ok" as const, data: { done, view: view() } });
        switch (command.type) {
          case "retry":
            return answer(await retry());
          case "select":
            return answer(select(command.accountRef));
          case "chooseProfile":
            choice = { ...choice, chooseProfile: true };
            selects += 1;
            active = null;
            remember(null);
            changed();
            await commands()
              .deactivateAccountScope()
              .catch(() => {});
            return answer(true);
          case "refresh": {
            const failed = await refresh();
            return failed === null ? answer(true) : { status: "error" as const, error: failed };
          }
          case "enter": {
            const entered = await enter(command.accountIdHex);
            return "failed" in entered ? { status: "error" as const, error: entered.failed } : answer(entered.done);
          }
          case "closeSetup": {
            const id = setup?.accountIdHex;
            if (id === undefined || !machines.find?.(id)?.cancelled) return answer(false);
            setup = null;
            setups += 1;
            changed();
            return answer(true);
          }
        }
      },
    } satisfies Partial<Commands>,
  };
}

export type FakeRoot = ReturnType<typeof createFakeRoot>;
