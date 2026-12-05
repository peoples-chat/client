// SPDX-License-Identifier: AGPL-3.0-only
// The rules of whitenoise-ios: RuntimeLifecycle.performBootstrap and resumeAfterForegroundActivation, AccountStore.
import { describe, expect, it, vi } from "vitest";
import { BackendError } from "../backend/call";
import { createFakeBackend, fakeAccount, fakePeople } from "../backend/fake";
import { backendAccounts } from "../features/settings/account/rules";
import {
  type Account,
  activeAccountKey,
  createSession,
  profileSelectionKey,
  resolvePresentation,
  retryDelays,
  type SessionOptions,
} from "./session";

const account = (accountRef: string, signedOut = false): Account => ({
  accountRef,
  accountIdHex: accountRef,
  displayName: accountRef,
  signedOut,
});

function storageWith(entries: Record<string, string> = {}) {
  const kept = new Map(Object.entries(entries));
  return {
    kept,
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  };
}

function open(options: Partial<SessionOptions> = {}, backend = createFakeBackend()) {
  const storage = storageWith();
  const accounts = list(account("a"));
  const session = createSession({ backend, accounts, storage, sleep: async () => {}, ...options });
  return { backend, storage, session, stop: session.start() };
}

const list = (...accounts: Account[]) => ({ load: vi.fn(async () => accounts) });
const settle = () => new Promise((resolve) => setTimeout(resolve));

describe("the start", () => {
  it("waits for the runtime", async () => {
    const backend = createFakeBackend();
    backend.setRuntimePhase("starting");
    const { session } = open({}, backend);
    await settle();
    expect(resolvePresentation(session.state())).toBe("bootstrap");
    backend.setRuntimePhase("running");
    await settle();
    expect(resolvePresentation(session.state())).toBe("main");
  });

  it("believes an event over an older answer", async () => {
    const backend = createFakeBackend();
    const gate = backend.hold("runtimeState");
    const { session } = open({}, backend);
    await gate.reached;
    backend.setRuntimePhase("failed", { code: "storageFull" });
    gate.release();
    await settle();
    expect(session.state().phase).toEqual({ kind: "failed", error: { code: "storageFull" }, retrying: false });
  });

  it("does nothing more once stopped", async () => {
    const { session, stop, backend } = open({ accounts: list(account("a")) });
    stop();
    await settle();
    backend.setRuntimePhase("failed", { code: "io" });
    expect(resolvePresentation(session.state())).toBe("bootstrap");
  });

  it("can be stopped and begun again", async () => {
    const { session, stop } = open({ accounts: list(account("a")) });
    stop();
    session.start();
    await settle();
    expect(resolvePresentation(session.state())).toBe("main");
  });
});

describe("the accounts", () => {
  it.each([
    ["onboarding", []],
    ["onboarding", [account("a", true)]],
    ["main", [account("a")]],
  ] as const)("lead to %s", async (presentation, accounts) => {
    const { session } = open({ accounts: list(...accounts) });
    await settle();
    expect(resolvePresentation(session.state())).toBe(presentation);
  });

  it("make the first signed-in one active, and remember it", async () => {
    const onActiveAccount = vi.fn();
    const { session, storage } = open({ accounts: list(account("a", true), account("b"), account("c")), onActiveAccount });
    await settle();
    expect(session.state().activeAccountRef).toBe("b");
    expect(storage.kept.get(activeAccountKey)).toBe("b");
    expect(onActiveAccount.mock.calls).toEqual([["b"]]);
  });

  it.each([
    ["kept", "b", "b"],
    ["another when it is signed out", "c", "a"],
    ["another when it is gone", "x", "a"],
  ])("from before: %s", async (_, stored, active) => {
    const accounts = list(account("a"), account("b"), account("c", true));
    const { session } = open({ accounts, storage: storageWith({ [activeAccountKey]: stored }) });
    await settle();
    expect(session.state().activeAccountRef).toBe(active);
  });

  it("are for the user to choose from after signing out, also after a restart", async () => {
    const accounts = list(account("a"), account("b"));
    const { session, storage } = open({ accounts });
    await settle();
    session.requestProfileSelection();
    expect(resolvePresentation(session.state())).toBe("profileSelection");
    expect([...storage.kept.keys()]).toEqual([profileSelectionKey]);

    const again = open({ accounts, storage });
    await settle();
    expect(resolvePresentation(again.session.state())).toBe("profileSelection");
    again.session.setActiveAccount("b");
    expect(resolvePresentation(again.session.state())).toBe("main");
    expect([...storage.kept]).toEqual([[activeAccountKey, "b"]]);
  });

  it("are tried again while they fail for a moment", async () => {
    const load = vi.fn(async () => [account("a")]);
    load
      .mockRejectedValueOnce(new BackendError({ code: "StorageBusy", details: "" }))
      .mockRejectedValueOnce(new BackendError({ code: "runtimeBusy" }))
      .mockRejectedValueOnce(new BackendError({ code: "storageBusy" }))
      .mockRejectedValueOnce(new BackendError({ code: "keystoreUnavailable" }));
    const sleep = vi.fn(async () => {});
    const { session } = open({ accounts: { load }, sleep });
    await settle();
    expect(sleep.mock.calls).toEqual([[100], [200], [400], [800]]);
    expect(resolvePresentation(session.state())).toBe("main");
  });

  it("retry a runtime's busy answer to listAccounts, as Rust sends it", async () => {
    const backend = createFakeBackend();
    const listAccounts = backend.commands.listAccounts;
    let refusals = 2;
    backend.commands.listAccounts = async () =>
      refusals-- > 0 ? { status: "error", error: { code: "runtimeBusy" } } : listAccounts();
    const sleep = vi.fn(async () => {});
    const { session } = open({ accounts: backendAccounts(backend), sleep }, backend);
    await settle();
    expect(sleep.mock.calls).toEqual([[100], [200]]);
    expect(session.state().phase.kind).not.toBe("failed");
  });

  it("fail after the last pause, and at once for other errors", async () => {
    const busy = vi.fn().mockRejectedValue(new BackendError({ code: "runtimeBusy" }));
    const first = open({ accounts: { load: busy } });
    await settle();
    expect(busy).toHaveBeenCalledTimes(retryDelays.length + 1);
    expect(first.session.state().phase).toMatchObject({ kind: "failed", error: { message: "runtimeBusy" } });

    const other = vi.fn().mockRejectedValue(new BackendError({ code: "Io", details: "" }));
    const second = open({ accounts: { load: other } });
    await settle();
    expect(other).toHaveBeenCalledTimes(1);
    expect(resolvePresentation(second.session.state())).toBe("failed");
  });

  it("can be refreshed; a failure is the caller's", async () => {
    const load = vi.fn(async () => [account("a")]);
    const { session } = open({ accounts: { load } });
    await settle();
    load.mockResolvedValueOnce([account("a"), account("b")]);
    await session.refreshAccounts();
    expect(session.state().accounts).toHaveLength(2);
    expect([session.canActivate("b"), session.canActivate("x")]).toEqual([true, false]);
    load.mockRejectedValueOnce(new Error("no"));
    await expect(session.refreshAccounts()).rejects.toThrow("no");
    expect(resolvePresentation(session.state())).toBe("main");
  });
});

describe("the background", () => {
  it("leaves the screens as they are, and reads the accounts again on the return", async () => {
    const accounts = list(account("a"));
    const { session, backend } = open({ accounts });
    await settle();
    for (const phase of ["suspending", "suspended", "starting"] as const) {
      backend.setRuntimePhase(phase);
      expect(resolvePresentation(session.state())).toBe("main");
    }
    backend.setRuntimePhase("running");
    await settle();
    expect(accounts.load).toHaveBeenCalledTimes(2);
    expect(resolvePresentation(session.state())).toBe("main");
  });

  it("drops a load under way, which starts again when the app comes back first", async () => {
    let answer = (_: Account[]) => {};
    const load = vi.fn(() => new Promise<Account[]>((resolve) => (answer = resolve)));
    const { session, backend } = open({ accounts: { load } });
    await settle();
    const late = answer;
    backend.setRuntimePhase("suspending");
    late([account("old")]);
    await settle();
    expect(resolvePresentation(session.state())).toBe("bootstrap");
    backend.setRuntimePhase("running");
    answer([account("new")]);
    await settle();
    expect(session.state().activeAccountRef).toBe("new");
  });

  it("fails when the return does", async () => {
    const { session, backend } = open({ accounts: list(account("a")) });
    await settle();
    backend.setRuntimePhase("suspended");
    backend.setRuntimePhase("starting");
    backend.setRuntimePhase("failed", { code: "storageFull" });
    expect(resolvePresentation(session.state())).toBe("failed");
  });
});

describe("an active account that is lost after the start", () => {
  const background = async ({ backend }: ReturnType<typeof open>) => {
    for (const phase of ["suspending", "suspended", "starting", "running"] as const) backend.setRuntimePhase(phase);
    await settle();
  };
  const refresh = ({ session }: ReturnType<typeof open>) => session.refreshAccounts();

  describe.each([
    ["the background", background],
    ["a refresh", refresh],
  ])("by %s", (_, readAgain) => {
    it.each([
      ["missing, with another signed in", [account("b")], "profileSelection"],
      ["signed out, with another signed in", [account("a", true), account("b")], "profileSelection"],
      ["missing, with none signed in", [account("b", true)], "onboarding"],
      ["missing, with none left", [], "onboarding"],
      ["signed out, with none signed in", [account("a", true), account("b", true)], "onboarding"],
    ] as const)("%s", async (_, after, presentation) => {
      const load = vi.fn(async (): Promise<Account[]> => [account("a"), account("b")]);
      const onActiveAccount = vi.fn();
      const opened = open({ accounts: { load }, onActiveAccount });
      await settle();
      expect(opened.session.state().activeAccountRef).toBe("a");
      load.mockResolvedValueOnce([...after]);
      await readAgain(opened);
      expect(load).toHaveBeenCalledTimes(2);
      expect(opened.session.state().activeAccountRef).toBeNull();
      expect(opened.session.state().accounts).toEqual(after);
      expect(resolvePresentation(opened.session.state())).toBe(presentation);
      expect(onActiveAccount.mock.calls).toEqual([["a"], [null]]);
      expect([...opened.storage.kept]).toEqual([]);
    });

    it("stays the user's choice, also when it comes back", async () => {
      const load = vi.fn(async (): Promise<Account[]> => [account("a"), account("b")]);
      const opened = open({ accounts: { load } });
      await settle();
      load.mockResolvedValueOnce([account("b")]);
      await readAgain(opened);
      await readAgain(opened);
      expect(resolvePresentation(opened.session.state())).toBe("profileSelection");
      opened.session.setActiveAccount("b");
      await readAgain(opened);
      expect(opened.session.state().activeAccountRef).toBe("b");
    });

    it("leaves onboarding for the choice when one is signed in, without making it active", async () => {
      const load = vi.fn(async (): Promise<Account[]> => []);
      const opened = open({ accounts: { load } });
      await settle();
      load.mockResolvedValueOnce([account("a")]);
      await readAgain(opened);
      expect(resolvePresentation(opened.session.state())).toBe("profileSelection");
    });
  });

  it("is replaced by the first one on a retry, as on a cold start", async () => {
    const load = vi.fn(async (): Promise<Account[]> => [account("a"), account("b")]);
    const { session, backend } = open({ accounts: { load } });
    await settle();
    backend.setRuntimePhase("failed", { code: "storageFull" });
    load.mockResolvedValueOnce([account("b")]);
    await session.retry();
    await settle();
    expect(session.state().activeAccountRef).toBe("b");
    expect(resolvePresentation(session.state())).toBe("main");
  });

  it("is looked for among those signed in when the first start was put off by the background", async () => {
    const answers: ((accounts: Account[]) => void)[] = [];
    const load = () => new Promise<Account[]>((resolve) => answers.push(resolve));
    const opened = open({ accounts: { load }, storage: storageWith({ [activeAccountKey]: "x" }) });
    await settle();
    await background(opened);
    answers[1]?.([account("a")]);
    await settle();
    expect(opened.session.state().activeAccountRef).toBe("a");
  });
});

// whitenoise-mac/whitenoise-mac/Core/AccountExit.swift (leaveSignedOutAccount, finishSigningOut)
describe("what the back end tells of the accounts", () => {
  /** The fake's accounts, as the app reads them; the first of `fakePeople` is active, its scope open. */
  async function following(...people: typeof fakePeople) {
    const backend = createFakeBackend();
    backend.setAccounts(people.map((person) => fakeAccount(person.accountIdHex, person.npub, person.accountIdHex)));
    const opened = open({ accounts: backendAccounts(backend) }, backend);
    await settle();
    const active = opened.session.state().activeAccountRef ?? "";
    await backend.commands.activateAccountScope(active);
    return { ...opened, active };
  }
  type Person = (typeof fakePeople)[number];
  const [ava, bo, cleo] = fakePeople as [Person, Person, Person];

  it("leaves an active account that another device unlinked for the choice of a profile", async () => {
    const { session, backend, active } = await following(ava, bo, cleo);
    expect(active).toBe(ava.accountIdHex);
    backend.hearUnlink(ava.accountIdHex);
    await settle();
    expect(session.state().activeAccountRef).toBeNull();
    expect(resolvePresentation(session.state())).toBe("profileSelection");
    expect(session.canActivate(ava.accountIdHex)).toBe(false);
  });

  it("asks also when one other account is left, as the back end does not move into it", async () => {
    const { session, backend } = await following(ava, bo);
    backend.hearUnlink(ava.accountIdHex);
    await settle();
    expect(resolvePresentation(session.state())).toBe("profileSelection");
    expect(backend.calls("activateAccountScope")).toHaveLength(1);
  });

  it("leads to onboarding when the unlinked account was the only one", async () => {
    const { session, backend } = await following(ava);
    backend.hearUnlink(ava.accountIdHex);
    await settle();
    expect(resolvePresentation(session.state())).toBe("onboarding");
  });

  it("leaves the active account alone when another one is unlinked, and knows of it", async () => {
    const { session, backend, active } = await following(ava, bo);
    backend.hearUnlink(bo.accountIdHex);
    await settle();
    expect(session.state().activeAccountRef).toBe(active);
    expect(session.canActivate(bo.accountIdHex)).toBe(false);
  });

  it("knows of an account that was removed elsewhere, and leaves it", async () => {
    const { session, backend } = await following(ava, bo);
    backend.setAccounts([fakeAccount(bo.accountIdHex, bo.npub, null)]);
    await settle();
    expect(session.state().accounts.map((account) => account.accountIdHex)).toEqual([bo.accountIdHex]);
    expect(session.state().activeAccountRef).toBeNull();
    expect(resolvePresentation(session.state())).toBe("profileSelection");
  });

  it("takes from the list only what is gone or signed out, and reads the source for nothing", async () => {
    const { session, backend } = await following(ava);
    const reads = backend.calls("listAccounts").length;
    // A new account waits for the flow that adds it: its setup may not be finished.
    backend.setAccounts([fakeAccount(ava.accountIdHex, ava.npub, null), fakeAccount(bo.accountIdHex, bo.npub, null)]);
    await settle();
    expect(session.canActivate(bo.accountIdHex)).toBe(false);
    expect(session.state().activeAccountRef).toBe(ava.accountIdHex);
    expect(backend.calls("listAccounts")).toHaveLength(reads);
  });

  it("ignores a list older than one it was told of", async () => {
    const { session, backend } = await following(ava, bo);
    const listed = (...people: Person[]) =>
      people.map((person) => fakeAccount(person.accountIdHex, person.npub, person.accountIdHex));
    backend.emit("accountsChanged", { list: { revision: "10", accounts: listed(ava, bo) } });
    backend.emit("accountsChanged", { list: { revision: "9", accounts: listed(bo) } });
    await settle();
    expect(session.state().activeAccountRef).toBe(ava.accountIdHex);
  });

  it("is not followed once stopped", async () => {
    const { session, backend, stop } = await following(ava);
    stop();
    backend.hearUnlink(ava.accountIdHex);
    await settle();
    expect(session.state().activeAccountRef).toBe(ava.accountIdHex);
  });

  it("closes what the back end has active when the user is to choose", async () => {
    const { session, backend } = await following(ava, bo);
    session.requestProfileSelection();
    await settle();
    expect(backend.calls("deactivateAccountScope")).toEqual([[]]);
  });
});

describe("a refresh", () => {
  /** A source whose answers are given by hand, in any order. */
  function held() {
    const answers: ((accounts: Account[]) => void)[] = [];
    const load = vi.fn(() => new Promise<Account[]>((resolve) => answers.push(resolve)));
    const answer = async (index: number, ...accounts: Account[]) => {
      answers[index]?.(accounts);
      await settle();
    };
    return { load, answer };
  }

  async function ready() {
    const source = held();
    const opened = open({ accounts: source });
    await settle();
    await source.answer(0, account("a"));
    return { ...source, ...opened };
  }

  it("that answers after the runtime failed leaves the failure", async () => {
    const { session, backend, answer } = await ready();
    const refreshed = session.refreshAccounts();
    backend.setRuntimePhase("failed", { code: "storageFull" });
    await answer(1, account("a"), account("b"));
    await refreshed;
    expect(resolvePresentation(session.state())).toBe("failed");
    expect(session.state().accounts).toEqual([account("a")]);
  });

  it("asked for during a failure leaves it too", async () => {
    const { session, backend, answer } = await ready();
    backend.setRuntimePhase("failed", { code: "storageFull" });
    const refreshed = session.refreshAccounts();
    await answer(1, account("a"), account("b"));
    await refreshed;
    expect(resolvePresentation(session.state())).toBe("failed");
    expect(session.state().accounts).toEqual([account("a")]);
  });

  it.each(["suspending", "suspended", "starting"] as const)("that answers after %s changes nothing", async (phase) => {
    const { session, backend, answer } = await ready();
    const refreshed = session.refreshAccounts();
    backend.setRuntimePhase(phase);
    await answer(1, account("b"));
    await refreshed;
    expect(session.state().accounts).toEqual([account("a")]);
    expect(session.state().activeAccountRef).toBe("a");
  });

  it("from before the background does not overwrite the accounts read on the return", async () => {
    const { session, backend, answer } = await ready();
    const refreshed = session.refreshAccounts();
    for (const phase of ["suspended", "starting", "running"] as const) backend.setRuntimePhase(phase);
    await answer(2, account("a"), account("b"));
    await answer(1, account("old"));
    await refreshed;
    expect(session.state().accounts).toEqual([account("a"), account("b")]);
  });

  it("does not overwrite a newer refresh that answered first", async () => {
    const { session, answer } = await ready();
    const older = session.refreshAccounts();
    const newer = session.refreshAccounts();
    await answer(2, account("a"), account("b"));
    await answer(1, account("old"));
    await Promise.all([older, newer]);
    expect(session.state().accounts).toEqual([account("a"), account("b")]);
    expect(session.state().activeAccountRef).toBe("a");
  });

  it("asked for before the user's choice of an account does not undo it", async () => {
    const { session, answer } = await ready();
    // As an event's refresh while onboarding enters a new account, which the older list does not have yet.
    const older = session.refreshAccounts();
    session.setActiveAccount("new");
    const newer = session.refreshAccounts();
    await answer(1, account("a"));
    expect(session.state().activeAccountRef).toBe("new");
    await answer(2, account("a"), account("new"));
    await Promise.all([older, newer]);
    expect(session.state().activeAccountRef).toBe("new");
    expect(session.state().accounts).toEqual([account("a"), account("new")]);
  });

  it("that answers after the stop changes nothing", async () => {
    const { session, stop, answer } = await ready();
    const refreshed = session.refreshAccounts();
    stop();
    await answer(1, account("b"));
    await refreshed;
    expect(session.state().activeAccountRef).toBe("a");
  });

  it("during the start does not end it, and is newer than the start's older answer", async () => {
    const { load, answer } = held();
    const { session } = open({ accounts: { load } });
    await settle();
    const refreshed = session.refreshAccounts();
    await answer(1, account("new"));
    await refreshed;
    expect(resolvePresentation(session.state())).toBe("bootstrap");
    await answer(0, account("old"));
    expect(session.state().accounts).toEqual([account("new")]);
    expect(session.state().activeAccountRef).toBe("new");
    expect(resolvePresentation(session.state())).toBe("main");
  });

  it("during a retry does not end it", async () => {
    const { session, backend, answer } = await ready();
    backend.setRuntimePhase("failed", { code: "storageFull" });
    await session.retry();
    const refreshed = session.refreshAccounts();
    await answer(2, account("a"), account("b"));
    await refreshed;
    expect(resolvePresentation(session.state())).toBe("failed");
    await answer(1, account("a"));
    expect(resolvePresentation(session.state())).toBe("main");
    expect(session.state().accounts).toHaveLength(2);
  });
});

describe("retry", () => {
  async function failed(options: Partial<SessionOptions> = {}) {
    const backend = createFakeBackend();
    backend.setRuntimePhase("failed", { code: "storageFull" });
    const opened = open(options, backend);
    await settle();
    expect(resolvePresentation(opened.session.state())).toBe("failed");
    return opened;
  }

  it("starts the runtime, with the failure on screen meanwhile", async () => {
    const { session, backend } = await failed({ accounts: list(account("a")) });
    const gate = backend.hold("startRuntime");
    const retry = session.retry();
    expect(session.state().phase).toEqual({ kind: "failed", error: { code: "storageFull" }, retrying: true });
    await session.retry();
    gate.release();
    await retry;
    await settle();
    expect(backend.calls("startRuntime")).toHaveLength(1);
    expect(resolvePresentation(session.state())).toBe("main");
  });

  it("shows why it failed again, and can be pressed again", async () => {
    const { session, backend } = await failed();
    backend.failNextStart({ code: "keystoreUnavailable" });
    await session.retry();
    expect(session.state().phase).toEqual({ kind: "failed", error: { code: "keystoreUnavailable" }, retrying: false });
    backend.refuse("startRuntime");
    await session.retry();
    expect(session.state().phase).toMatchObject({ kind: "failed", retrying: false });
    await session.retry();
    await settle();
    expect(resolvePresentation(session.state())).toBe("main");
  });

  it("reads the accounts again when only they had failed", async () => {
    const load = vi.fn(async () => [account("a")]);
    load.mockRejectedValueOnce({ code: "Io" });
    const { session } = open({ accounts: { load } });
    await settle();
    expect(resolvePresentation(session.state())).toBe("failed");
    await session.retry();
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    expect(resolvePresentation(session.state())).toBe("main");
  });

  it("is the user's: a return to the foreground does not retry", async () => {
    const load = vi.fn().mockRejectedValueOnce({ code: "Io" });
    const { session, backend } = open({ accounts: { load } });
    await settle();
    for (const phase of ["suspended", "starting", "running"] as const) backend.setRuntimePhase(phase);
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    expect(resolvePresentation(session.state())).toBe("failed");
  });

  it("does nothing when nothing failed", async () => {
    const { session, backend } = open();
    await settle();
    await session.retry();
    expect(backend.calls("startRuntime")).toEqual([]);
  });
});
