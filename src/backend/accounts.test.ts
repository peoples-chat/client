// SPDX-License-Identifier: AGPL-3.0-only
// The accounts area of the fake, which answers as core/crates/domain/src/identity/accounts/ does.
import { readFileSync } from "node:fs";
import { describe, expect, expectTypeOf, it } from "vitest";
import type { AccountAttention, AccountItem, AccountList, OpenError } from "./backend";
import { unwrap } from "./call";
import { createFakeBackend, type FakeBackend, fail, fakeAccount, fakePeople, fakePhone } from "./fake";
import { fakeShare } from "./fake/areas/share";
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
  });

  it("that another device unlinked are left when the list is read", async () => {
    const { backend, told } = await withAccounts(alice);
    await backend.commands.activateAccountScope(alice.npub);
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
    // Bob is not moved into: the next account is the front end's choice.
    expect(told).toEqual(["in", null]);
  });

  it("can fail as Rust's do", async () => {
    const backend = createFakeBackend();
    const unknown = fail({ code: "UnknownAccount", accountRef: "nobody" });
    expect(await backend.commands.signOut("nobody")).toEqual(unknown);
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

  it("leaves the next account to the front end, also the only one left, and ends in onboarding", async () => {
    const { backend, told } = await withAccounts(alice, bob, carol);
    const scope = await unwrap(backend.commands.activateAccountScope(alice.accountIdHex));
    const first = await unwrap(backend.commands.signOut(alice.npub));
    expect(first).toMatchObject({ outcome: { localCleanup: { completed: true } }, next: { type: "choose" } });
    expect(told).toEqual(["out in in", null]);
    expect(backend.openSubscription(scope.scopeId, "x", 0)).toEqual({ status: "error", error: { code: "scopeClosed" } });

    await backend.commands.activateAccountScope(bob.accountIdHex);
    told.length = 0;
    expect((await unwrap(backend.commands.signOut(bob.npub))).next).toEqual({ type: "choose" });
    expect(told).toEqual(["out out in", null]);
    expect((await unwrap(backend.commands.signOut(carol.npub))).next).toEqual({ type: "onboarding" });
    expect((await unwrap(backend.commands.signOut(carol.npub))).outcome).toBeNull();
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

  it("here only reports nothing, and every way out says which account went", async () => {
    const { backend } = await withAccounts(alice, bob, carol);
    const gone: string[] = [];
    await backend.listen("accountRemoved", ({ accountIdHex }) => gone.push(accountIdHex));
    const here = await unwrap(backend.commands.removeAccountLocally(alice.npub));
    expect(here).toMatchObject({ removed: true, outcome: null });
    await unwrap(backend.commands.removeAccount(bob.npub));
    expect(await unwrap(backend.commands.eraseAppData())).toEqual({ type: "onboarding" });
    expect(gone).toEqual([alice.accountIdHex, bob.accountIdHex, carol.accountIdHex]);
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
      expect(await backend.commands.loginRecoveringIncompleteSetup(bad, true)).toEqual(
        fail({ code: "InvalidIdentity", details: "not a private key" }),
      );
    expect((await unwrap(backend.commands.loginRecoveringIncompleteSetup(" NSEC1abc ", true))).scope).not.toBeNull();
    expect(await backend.commands.loginRecoveringIncompleteSetup("nsec1abc", false)).toEqual(
      fail({ code: "AccountSetupRecoveryRequired" }),
    );
    expect((await backend.commands.loginRecoveringIncompleteSetup("nsec1abc", true)).status).toBe("ok");
  });
});

describe("keys", () => {
  it("are exported raw, and encrypted with a password that is long enough", async () => {
    const backend = createFakeBackend();
    expect(await unwrap(backend.commands.revealNsec(alice.npub))).toMatch(/^nsec1/);
    expect(await unwrap(backend.commands.exportEncryptedSecretKey(alice.npub, "long password"))).toMatch(/^ncryptsec1/);
    expect(await backend.commands.exportEncryptedSecretKey(alice.npub, "")).toEqual(fail({ code: "EmptyPassphrase" }));
    const tooShort = fail({ code: "PassphraseTooShort", minimum: 12 });
    expect(await backend.commands.exportEncryptedSecretKey(alice.npub, "eleven char")).toEqual(tooShort);
    expect(await backend.commands.saveAccountKey(alice.npub, "eleven char", "key", "Share")).toEqual(tooShort);
  });

  it("have the shortest password the core says", async () => {
    const accounts = readFileSync("core/crates/domain/src/identity/accounts/mod.rs", "utf8");
    const { keyPasswordMinimum } = await createFakeBackend().commands.limits();
    expect(accounts).toContain(`pub const KEY_PASSWORD_MINIMUM: u32 = ${keyPasswordMinimum};`);
  });

  it("are saved as a file on a computer, and go to the share sheet as one on a phone", async () => {
    const computer = createFakeBackend();
    expect(await unwrap(computer.commands.saveAccountKey(alice.npub, "long password", "../My key", "Share"))).toEqual({
      type: "saved",
      fileName: "My key.txt",
    });
    expect(await computer.commands.saveAccountKey(alice.npub, "", "key", "Share")).toEqual(
      fail({ code: "EmptyPassphrase" }),
    );
    expect(await computer.commands.saveAccountKey("nobody", "long password", "key", "Share")).toEqual(
      fail({ code: "UnknownAccount", accountRef: "nobody" }),
    );

    const phone = fakePhone({ share: fakeShare({ answer: { type: "noTarget" } }) });
    const onPhone = createFakeBackend({}, { phone });
    expect(await unwrap(onPhone.commands.saveAccountKey(alice.npub, "long password", "key.txt", "Share"))).toEqual({
      type: "noTarget",
    });
    expect(phone.share.shared).toEqual([
      { text: null, leases: [], title: "Share", files: [{ fileName: "key.txt", mediaType: "text/plain" }] },
    ]);
  });

  it("are copied to the clipboard for two minutes, and blank text is not", async () => {
    const backend = createFakeBackend();
    expect(await backend.commands.copySecretText("ncryptsec1abc")).toEqual({ type: "copied", seconds: 120 });
    expect(await backend.commands.copySecretText("  ")).toEqual({ type: "failed" });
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
      accounts: [{ accountIdHex: alice.accountIdHex, state: { type: "unavailable", reason: "preparing" }, rowCount: null }],
      applicationBadgeCount: null,
      elsewhere: 0,
    };
    backend.sendUpdate(open.subId, update);
    expect(seen[1]).toEqual(update);
    stop();
  });
});
