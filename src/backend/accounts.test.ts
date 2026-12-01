// SPDX-License-Identifier: AGPL-3.0-only
// The accounts area of the fake, which answers as src-tauri/src/accounts/ does.
import { describe, expect, expectTypeOf, it } from "vitest";
import type { AccountAttention, AccountItem, AccountList, OpenError } from "./backend";
import { unwrap } from "./call";
import { createFakeBackend, type FakeBackend, fail, fakeAccount, fakePeople } from "./fake";
import { followSubscription } from "./subscription";

const [alice, bob, carol] = fakePeople;
if (!alice || !bob || !carol) throw new Error("the fake knows too few people");

/** A fake with these accounts, and what it told its listeners. */
async function withAccounts(...people: { accountIdHex: string; npub: string }[]) {
  const backend = createFakeBackend();
  backend.setAccounts(people.map((person) => fakeAccount(person.accountIdHex, person.npub, null)));
  const told: (string | null)[] = [];
  await backend.listen("accountsChanged", ({ list }) =>
    told.push(list.accounts.map((account) => (account.signedOut ? "out" : "in")).join(" ")),
  );
  await backend.listen("accountScopeChanged", ({ scope }) => told.push(scope?.accountIdHex ?? null));
  return { backend, told };
}

const list = (backend: FakeBackend): Promise<AccountList> => unwrap(backend.commands.listAccounts());

describe("accounts", () => {
  it("are listed with a higher revision after each change", async () => {
    const backend = createFakeBackend();
    const before = await list(backend);
    expect(before.accounts.map((account) => account.accountIdHex)).toEqual(fakePeople.map((p) => p.accountIdHex));
    await backend.commands.signOut(alice.npub);
    const after = await list(backend);
    expect(Number(after.revision)).toBeGreaterThan(Number(before.revision));
    expect(after.accounts[0]?.signedOut).toBe(true);
    expect(before.accounts[0]?.signedOut).toBe(false);
  });

  it("are restored: the preferred one, then the one that is active, else the first signed in", async () => {
    const { backend } = await withAccounts(alice, bob);
    const restore = async (preferred: string | null) => (await unwrap(backend.commands.restoreAccount(preferred))).next;
    const first = await restore(bob.accountIdHex);
    expect(first).toMatchObject({ type: "switched", scope: { accountIdHex: bob.accountIdHex } });
    expect(await restore(alice.accountIdHex)).toEqual(first);
    const other = await withAccounts(alice, bob);
    expect((await unwrap(other.backend.commands.restoreAccount("gone"))).next).toMatchObject({
      scope: { accountIdHex: alice.accountIdHex },
    });
    other.backend.setAccounts([]);
    await other.backend.commands.deactivateAccountScope();
    expect((await unwrap(other.backend.commands.restoreAccount(null))).next).toEqual({ type: "onboarding" });
  });

  it("that are signed out or unlinked cannot be switched to", async () => {
    const { backend } = await withAccounts(alice, bob, carol);
    await backend.commands.signOut(alice.accountIdHex);
    backend.unlinkAccount(bob.accountIdHex);
    expect(await backend.commands.activateAccountScope(alice.npub)).toEqual(
      fail({ code: "UnknownAccount", accountRef: alice.npub }),
    );
    expect(await backend.commands.activateAccountScope(bob.npub)).toEqual(
      fail({ code: "AccountUnlinked", accountRef: bob.npub }),
    );
    expect((await backend.commands.signInAccount(bob.npub)).status).toBe("error");
  });

  it("that another device unlinked are left when the list is read", async () => {
    const { backend, told } = await withAccounts(alice);
    await backend.commands.restoreAccount(null);
    backend.unlinkAccount(alice.accountIdHex);
    expect((await list(backend)).accounts[0]?.unlinked).toBe(true);
    expect(told).toEqual(["out", null]);
  });

  it("that are gone are left when the list is read", async () => {
    const { backend, told } = await withAccounts(alice, bob);
    await backend.commands.activateAccountScope(alice.npub);
    backend.setAccounts([fakeAccount(bob.accountIdHex, bob.npub, null)]);
    told.length = 0;
    await list(backend);
    expect(told).toEqual(["in", bob.accountIdHex]);
  });

  it("can fail as Rust's do", async () => {
    const backend = createFakeBackend();
    const unknown = fail({ code: "UnknownAccount", accountRef: "nobody" });
    expect(await backend.commands.signOut("nobody")).toEqual(unknown);
    expect(await backend.commands.signInAccount("nobody")).toEqual(unknown);
    expect(await backend.commands.revealNsec("nobody")).toEqual(unknown);
    expect(await backend.commands.accountSetupReadiness("nobody")).toEqual(unknown);
    backend.fail("removeAccount", { code: "AccountWorkerBusy" });
    expect(await backend.commands.removeAccount(alice.npub)).toEqual(fail({ code: "AccountWorkerBusy" }));
    backend.setRuntimePhase("failed", { code: "storageBusy" });
    expect(await backend.commands.listAccounts()).toEqual({ status: "error", error: { code: "runtimeUnavailable" } });
    type Failure = Extract<Awaited<ReturnType<typeof backend.commands.signOut>>, { status: "error" }>;
    expectTypeOf<Failure["error"]>().toEqualTypeOf<OpenError>();
  });
});

describe("signing out", () => {
  it("leaves another active account alone", async () => {
    const { backend, told } = await withAccounts(alice, bob);
    await backend.commands.activateAccountScope(alice.accountIdHex);
    expect((await unwrap(backend.commands.signOut(bob.npub))).next).toEqual({ type: "stay" });
    expect(told).toEqual(["in out"]);
  });

  it("moves into the only account left, asks between several, and ends in onboarding", async () => {
    const { backend, told } = await withAccounts(alice, bob, carol);
    const scope = await unwrap(backend.commands.activateAccountScope(alice.accountIdHex));
    const first = await unwrap(backend.commands.signOut(alice.npub));
    expect(first).toMatchObject({ outcome: { localCleanup: { completed: true } }, next: { type: "choose" } });
    expect(told).toEqual(["out in in", null]);
    expect(backend.openSubscription(scope.scopeId, "x", 0)).toEqual({ status: "error", error: { code: "scopeClosed" } });

    await backend.commands.activateAccountScope(bob.accountIdHex);
    expect((await unwrap(backend.commands.signOut(bob.npub))).next).toMatchObject({
      type: "switched",
      scope: { accountIdHex: carol.accountIdHex },
    });
    expect((await unwrap(backend.commands.signOut(carol.npub))).next).toEqual({ type: "onboarding" });
    expect((await unwrap(backend.commands.signOut(carol.npub))).outcome).toBeNull();
  });

  it("is undone by signing in", async () => {
    const { backend, told } = await withAccounts(alice);
    await backend.commands.signOut(alice.npub);
    told.length = 0;
    const back = await unwrap(backend.commands.signInAccount(alice.npub));
    expect(back.account.signedOut).toBe(false);
    expect(back.scope?.accountIdHex).toBe(alice.accountIdHex);
    expect(told).toEqual(["in", alice.accountIdHex]);
  });
});

describe("removing an account", () => {
  it("reports the wipe, and has nothing to report for one that was signed out or is gone", async () => {
    const { backend } = await withAccounts(alice, bob, carol);
    await backend.commands.signOut(bob.npub);
    backend.unlinkAccount(carol.accountIdHex);
    const remove = (person: { npub: string }) => unwrap(backend.commands.removeAccount(person.npub));
    expect((await remove(alice)).outcome).toMatchObject({ siblingsNotReached: false });
    expect((await remove(bob)).outcome).toBeNull();
    expect((await remove(carol)).outcome).not.toBeNull();
    expect(await remove(carol)).toMatchObject({ removed: true, outcome: null, next: { type: "onboarding" } });
    expect((await list(backend)).accounts).toEqual([]);
  });
});

describe("a new account", () => {
  it("is created with its profile, and is the active one", async () => {
    const { backend, told } = await withAccounts();
    const created = await unwrap(backend.commands.createIdentity({ displayName: "Chosen Heron" }));
    expect(created.profile.displayName).toBe("Chosen Heron");
    expect(created.account).toMatchObject({ displayName: "Chosen Heron", signedOut: false } satisfies Partial<AccountItem>);
    expect(created.readiness).toBe("localReady");
    expect(told).toEqual(["in", created.account.accountIdHex]);
    const other = await unwrap(backend.commands.createIdentity(null));
    expect(other.account.accountIdHex).not.toBe(created.account.accountIdHex);
    expect(other.profile.displayName).not.toBe("");
  });

  it("is signed in with a private key only", async () => {
    const { backend } = await withAccounts();
    for (const bad of ["", alice.npub, "ncryptsec1abc"])
      expect(await backend.commands.login(bad)).toEqual(fail({ code: "InvalidIdentity", details: "not a private key" }));
    expect((await unwrap(backend.commands.login(" NSEC1abc "))).scope).not.toBeNull();
    expect(await backend.commands.loginRecoveringIncompleteSetup("nsec1abc", false)).toEqual(
      fail({ code: "AccountSetupRecoveryRequired" }),
    );
    expect((await backend.commands.loginRecoveringIncompleteSetup("nsec1abc", true)).status).toBe("ok");
  });
});

describe("keys", () => {
  it("are exported raw, and encrypted with a password that is not empty", async () => {
    const backend = createFakeBackend();
    expect(await unwrap(backend.commands.revealNsec(alice.npub))).toMatch(/^nsec1/);
    expect(await unwrap(backend.commands.exportEncryptedSecretKey(alice.npub, "long"))).toMatch(/^ncryptsec1/);
    expect(await backend.commands.exportEncryptedSecretKey(alice.npub, "")).toEqual(fail({ code: "EmptyPassphrase" }));
  });
});

describe("account attention", () => {
  it("has every signed-in account, and outlives a switch", async () => {
    const { backend } = await withAccounts(alice, bob, carol);
    await backend.commands.signOut(bob.npub);
    const seen: AccountAttention[] = [];
    const stop = followSubscription<AccountAttention>(backend, (channel) => backend.commands.openAccountAttention(channel), {
      onSnapshot: (snapshot) => seen.push(snapshot),
      onUpdate: (update) => seen.push(update),
    });
    await expect.poll(() => seen.length).toBe(1);
    expect(seen[0]?.accounts.map((entry) => entry.accountIdHex)).toEqual([alice.accountIdHex, carol.accountIdHex]);
    await backend.commands.activateAccountScope(alice.accountIdHex);
    await backend.commands.activateAccountScope(carol.accountIdHex);

    const [open] = backend.openSubscriptions();
    if (!open) throw new Error("closed by the switch");
    const update: AccountAttention = {
      accounts: [{ accountIdHex: alice.accountIdHex, state: { type: "unavailable", reason: "preparing" } }],
      applicationBadgeCount: null,
    };
    backend.sendUpdate(open.subId, update);
    expect(seen[1]).toEqual(update);
    stop();
  });
});
