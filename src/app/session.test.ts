// SPDX-License-Identifier: AGPL-3.0-only
// The rules of whitenoise-ios: RuntimeLifecycle.performBootstrap and resumeAfterForegroundActivation, AccountStore. The
// core has them (core/crates/domain/src/session/root/tests.rs); these run them through the fake's copy (fake/root.ts),
// as the page follows it.
import { describe, expect, it, vi } from "vitest";
import type { AccountItem } from "../backend/backend";
import { BackendError, unwrap } from "../backend/call";
import { createFakeBackend, type FakeBackend, fakeAccount, fakePeople } from "../backend/fake";
import { createSession, type SessionOptions } from "./session";

/** An account the fake lists, named by its id. */
const item = (id: string, signedOut = false): AccountItem => ({ ...fakeAccount(id, "", id), signedOut });

function withAccounts(...accounts: AccountItem[]) {
  const backend = createFakeBackend();
  backend.setAccounts(accounts);
  return backend;
}

function open(backend: FakeBackend = withAccounts(item("a")), options: Partial<SessionOptions> = {}) {
  const session = createSession({ backend, prepare: async () => {}, ...options });
  return { backend, session, stop: session.start() };
}

const settle = () => new Promise((resolve) => setTimeout(resolve));
const presentation = ({ session }: ReturnType<typeof open>) => session.state().presentation;

describe("the start", () => {
  it("waits for the runtime", async () => {
    const backend = withAccounts(item("a"));
    backend.setRuntimePhase("starting");
    const opened = open(backend);
    await settle();
    expect(presentation(opened)).toBe("bootstrap");
    backend.setRuntimePhase("running");
    await settle();
    expect(presentation(opened)).toBe("main");
  });

  it("asks the core for nothing before it is prepared: what the web view kept is the core's first", async () => {
    let prepared = () => {};
    const backend = withAccounts(item("a"));
    const opened = open(backend, { prepare: () => new Promise((resolve) => (prepared = resolve)) });
    await settle();
    expect(backend.calls("openRoot")).toEqual([]);
    expect(backend.calls("listAccounts")).toEqual([]);
    prepared();
    await settle();
    expect(presentation(opened)).toBe("main");
  });

  it("hands over the account the web view remembered", async () => {
    localStorage.setItem("marmot.activeAccountRef", "b");
    const backend = withAccounts(item("a"), item("b"));
    const session = createSession({ backend });
    session.start();
    await settle();
    expect(session.state().activeAccountRef).toBe("b");
    expect(localStorage.getItem("marmot.activeAccountRef")).toBeNull();
  });

  it("shows the newest view: an older one that comes later changes nothing", async () => {
    const opened = open();
    await settle();
    const { view } = await unwrap(opened.backend.commands.sendRoot({ type: "refresh" }));
    opened.backend.emit("rootChanged", { view: { ...view, version: "1", presentation: "onboarding" } });
    expect(presentation(opened)).toBe("main");
  });

  it("does nothing more once stopped", async () => {
    const backend = withAccounts(item("a"));
    backend.setRuntimePhase("starting");
    const opened = open(backend);
    await settle();
    opened.stop();
    backend.setRuntimePhase("running");
    await settle();
    expect(presentation(opened)).toBe("bootstrap");
  });

  it("can be stopped and begun again", async () => {
    const opened = open();
    opened.stop();
    opened.session.start();
    await settle();
    expect(presentation(opened)).toBe("main");
  });

  it("fails when the core cannot be asked, and asks again on Retry", async () => {
    const backend = withAccounts(item("a"));
    backend.refuse("openRoot");
    const opened = open(backend);
    await settle();
    expect(presentation(opened)).toBe("failed");
    const gate = backend.hold("openRoot");
    const retried = opened.session.retry();
    expect(opened.session.state().phase).toEqual({ kind: "failed", error: { code: "runtimeUnavailable" }, retrying: true });
    gate.release();
    await retried;
    await settle();
    expect(presentation(opened)).toBe("main");
  });
});

describe("the accounts", () => {
  it.each([
    ["onboarding", []],
    ["onboarding", [item("a", true)]],
    ["main", [item("a")]],
  ] as const)("lead to %s", async (shown, accounts) => {
    const opened = open(withAccounts(...accounts));
    await settle();
    expect(presentation(opened)).toBe(shown);
  });

  it("make the first signed-in one active, and remember it", async () => {
    const onActiveAccount = vi.fn();
    const backend = withAccounts(item("a", true), item("b"), item("c"));
    const { session } = open(backend, { onActiveAccount });
    await settle();
    expect(session.state().activeAccountRef).toBe("b");
    expect(backend.sessionChoice.choice.activeAccountRef).toBe("b");
    expect(onActiveAccount.mock.calls).toEqual([["b"]]);
    // What the settings show of them is the core's too.
    expect(session.state().profiles).toEqual({
      signedIn: [
        { accountRef: "b", mark: "active" },
        { accountRef: "c", mark: null },
      ],
      others: ["c"],
      keyMissing: [],
    });
  });

  it.each([
    ["kept", "b", "b"],
    ["another when it is signed out", "c", "a"],
    ["another when it is gone", "x", "a"],
  ])("from before: %s", async (_, stored, active) => {
    const backend = withAccounts(item("a"), item("b"), item("c", true));
    backend.sessionChoice.choice = { activeAccountRef: stored, chooseProfile: false };
    const { session } = open(backend);
    await settle();
    expect(session.state().activeAccountRef).toBe(active);
  });

  it("are for the user to choose from after signing out, also after a restart", async () => {
    const backend = withAccounts(item("a"), item("b"));
    const { session } = open(backend);
    await settle();
    await session.requestProfileSelection();
    expect(session.state().presentation).toBe("profileSelection");
    expect(backend.sessionChoice.choice).toEqual({ activeAccountRef: null, chooseProfile: true });
    expect(backend.calls("deactivateAccountScope")).toHaveLength(1);

    const again = withAccounts(item("a"), item("b"));
    again.sessionChoice.choice = backend.sessionChoice.choice;
    const restarted = open(again);
    await settle();
    expect(presentation(restarted)).toBe("profileSelection");
    expect(await restarted.session.setActiveAccount("b")).toBe(true);
    expect(presentation(restarted)).toBe("main");
    expect(again.sessionChoice.choice).toEqual({ activeAccountRef: "b", chooseProfile: false });
  });

  it("are not opened when signed out", async () => {
    const opened = open(withAccounts(item("a"), item("b", true)));
    await settle();
    expect(opened.session.canActivate("b")).toBe(false);
    expect(await opened.session.setActiveAccount("b")).toBe(false);
    expect(opened.session.state().activeAccountRef).toBe("a");
  });

  it("are tried again while they fail for a moment", async () => {
    const backend = withAccounts(item("a"));
    backend.fail("listAccounts", { code: "StorageBusy", details: "" });
    backend.fail("listAccounts", { code: "RuntimeBusy" });
    const opened = open(backend);
    await vi.waitFor(() => expect(presentation(opened)).toBe("main"), { timeout: 2000 });
    expect(backend.calls("listAccounts")).toHaveLength(3);
  });

  it("fail at once for other errors", async () => {
    const backend = withAccounts(item("a"));
    backend.fail("listAccounts", { code: "StorageFull", details: "" });
    const opened = open(backend);
    await settle();
    expect(opened.session.state().phase).toEqual({
      kind: "failed",
      error: { code: "StorageFull", details: "" },
      retrying: false,
    });
  });

  it("can be refreshed; a failure is the caller's, and the screens stay", async () => {
    const backend = withAccounts(item("a"));
    const opened = open(backend);
    await settle();
    backend.setAccounts([item("a"), item("b")]);
    await opened.session.refreshAccounts();
    expect(opened.session.state().accounts.map(({ accountRef }) => accountRef)).toEqual(["a", "b"]);
    backend.fail("listAccounts", { code: "StorageFull", details: "" });
    await expect(opened.session.refreshAccounts()).rejects.toBeInstanceOf(BackendError);
    expect(presentation(opened)).toBe("main");
  });

  it("are named by their own name, or else their key shortened", async () => {
    const opened = open(withAccounts(fakeAccount("a", "npub1abcdefghijklmnopqrstuvwxyz", null)));
    await settle();
    expect(opened.session.state().accounts[0]?.displayName).toBe("npub1abc…uvwxyz");
  });
});

describe("the background", () => {
  it("leaves the screens as they are, and reads the accounts again on the return", async () => {
    const opened = open();
    await settle();
    for (const phase of ["suspending", "suspended", "starting"] as const) {
      opened.backend.setRuntimePhase(phase);
      expect(presentation(opened)).toBe("main");
    }
    opened.backend.setRuntimePhase("running");
    await settle();
    expect(opened.backend.calls("listAccounts")).toHaveLength(2);
    expect(presentation(opened)).toBe("main");
  });

  it("fails when the return does", async () => {
    const opened = open();
    await settle();
    opened.backend.setRuntimePhase("suspended");
    opened.backend.setRuntimePhase("starting");
    opened.backend.setRuntimePhase("failed", { code: "storageFull" });
    expect(presentation(opened)).toBe("failed");
  });

  it("does not bring back an active account that was lost", async () => {
    const backend = withAccounts(item("a"), item("b"));
    const opened = open(backend);
    await settle();
    backend.setAccounts([item("b")]);
    for (const phase of ["suspending", "suspended", "starting", "running"] as const) backend.setRuntimePhase(phase);
    await settle();
    expect(opened.session.state().activeAccountRef).toBeNull();
    expect(presentation(opened)).toBe("profileSelection");
  });
});

// whitenoise-mac/whitenoise-mac/Core/AccountExit.swift (leaveSignedOutAccount, finishSigningOut)
describe("what the back end tells of the accounts", () => {
  type Person = (typeof fakePeople)[number];
  const [ava, bo] = fakePeople as [Person, Person];

  async function following(...people: Person[]) {
    const backend = createFakeBackend();
    backend.setAccounts(people.map((person) => fakeAccount(person.accountIdHex, person.npub, null)));
    const opened = open(backend);
    await settle();
    await backend.commands.activateAccountScope(opened.session.state().activeAccountRef ?? "");
    return opened;
  }

  it("leaves an active account that another device unlinked for the choice of a profile", async () => {
    const opened = await following(ava, bo);
    opened.backend.hearUnlink(ava.accountIdHex);
    await settle();
    expect(opened.session.state().activeAccountRef).toBeNull();
    expect(presentation(opened)).toBe("profileSelection");
    expect(opened.session.canActivate(ava.accountIdHex)).toBe(false);
  });

  it("leads to onboarding when the unlinked account was the only one", async () => {
    const opened = await following(ava);
    opened.backend.hearUnlink(ava.accountIdHex);
    await settle();
    expect(presentation(opened)).toBe("onboarding");
  });
});

describe("retry", () => {
  async function failed() {
    const backend = withAccounts(item("a"));
    backend.setRuntimePhase("failed", { code: "storageFull" });
    const opened = open(backend);
    await settle();
    expect(presentation(opened)).toBe("failed");
    return opened;
  }

  it("starts the runtime, with the failure on screen meanwhile", async () => {
    const { session, backend } = await failed();
    const gate = backend.hold("startRuntime");
    const retry = session.retry();
    await gate.reached;
    expect(session.state().phase).toEqual({ kind: "failed", error: { code: "storageFull" }, retrying: true });
    await session.retry();
    gate.release();
    await retry;
    await settle();
    expect(backend.calls("startRuntime")).toHaveLength(1);
    expect(session.state().presentation).toBe("main");
  });

  it("shows why it failed again, and can be pressed again", async () => {
    const { session, backend } = await failed();
    backend.failNextStart({ code: "keystoreUnavailable" });
    await session.retry();
    expect(session.state().phase).toEqual({ kind: "failed", error: { code: "keystoreUnavailable" }, retrying: false });
    await session.retry();
    await settle();
    expect(session.state().presentation).toBe("main");
  });

  it("reads the accounts again when only they had failed", async () => {
    const backend = withAccounts(item("a"));
    backend.fail("listAccounts", { code: "Io", details: "" });
    const opened = open(backend);
    await settle();
    expect(presentation(opened)).toBe("failed");
    await opened.session.retry();
    await settle();
    expect(backend.calls("listAccounts")).toHaveLength(2);
    expect(presentation(opened)).toBe("main");
  });

  it("is the user's: a return to the foreground does not retry", async () => {
    const backend = withAccounts(item("a"));
    backend.fail("listAccounts", { code: "Io", details: "" });
    const opened = open(backend);
    await settle();
    for (const phase of ["suspended", "starting", "running"] as const) backend.setRuntimePhase(phase);
    await settle();
    expect(backend.calls("listAccounts")).toHaveLength(1);
    expect(presentation(opened)).toBe("failed");
  });

  it("does nothing when nothing failed", async () => {
    const opened = open();
    await settle();
    await opened.session.retry();
    expect(opened.backend.calls("startRuntime")).toEqual([]);
  });
});
