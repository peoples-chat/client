// SPDX-License-Identifier: AGPL-3.0-only
// The onboarding area of the fake, which answers as core/crates/domain/src/identity/onboarding/ does. Partly translated from
// whitenoise-mac/whitenoise-macTests/OnboardingCoordinatorTests.swift.
import { describe, expect, expectTypeOf, it } from "vitest";
import type { OnboardingFinding, OnboardingSnapshot, OnboardingStep, OpenError } from "./backend";
import { unwrap } from "./call";
import {
  createFakeBackend,
  type FakeBackend,
  fail,
  fakeAccount,
  fakeOnboarding,
  fakeOnboardingProposal,
  fakeOnboardingStep,
  fakePeople,
} from "./fake";
import { followSubscription } from "./subscription";

const [alice] = fakePeople;
if (!alice) throw new Error("the fake knows nobody");
const id = alice.accountIdHex;
const refused = fail({ code: "OnboardingActionUnavailable" });
const key = "nsec1notakey";

const statuses = (snapshot: OnboardingSnapshot) => snapshot.steps.map((step) => step.status).join(" ");

/** A fake with one account that has this setup, and is active. */
async function withSetup(setup: Parameters<FakeBackend["setOnboarding"]>[1]) {
  const backend = createFakeBackend();
  backend.setAccounts([fakeAccount(id, alice?.npub ?? "", null)]);
  backend.setOnboarding(id, setup);
  const scope = await unwrap(backend.commands.activateAccountScope(id));
  return { backend, commands: backend.commands, scope };
}

describe("signing in with a key", () => {
  it("makes its account the active one, with a setup nobody has run", async () => {
    const backend = createFakeBackend();
    backend.setAccounts([]);
    const told: (string | undefined)[] = [];
    await backend.listen("accountScopeChanged", ({ scope }) => told.push(scope?.accountIdHex));
    const begun = await unwrap(backend.commands.beginOnboarding(`  ${key} `));
    expect(begun.snapshot?.steps.every((step) => step.status === "pending")).toBe(true);
    expect(begun.scope?.accountIdHex).toBe(begun.account.accountIdHex);
    expect(told).toEqual([begun.account.accountIdHex]);
    expect(await unwrap(backend.commands.listOnboarding())).toEqual([
      { accountIdHex: begun.account.accountIdHex, state: { type: "unfinished", snapshot: begun.snapshot } },
    ]);
  });

  it("takes private keys only", async () => {
    const { commands } = createFakeBackend();
    expect(await commands.beginOnboarding(alice.npub)).toEqual(
      fail({ code: "InvalidIdentity", details: "not a private key" }),
    );
  });
});

describe("the checks", () => {
  it("run to the notice about this device, and to the end once it is acknowledged", async () => {
    const { backend, commands } = await withSetup(fakeOnboarding(id));
    const running: boolean[] = [];
    await backend.listen("accountsChanged", ({ list }) => running.push(list.accounts[0]?.running ?? false));
    const asked = await unwrap(commands.advanceOnboarding(id, false));
    expect(statuses(asked)).toBe("passed passed passed passed needsInput pending");
    expect(asked.singleDeviceNotice?.discovery).toBe("noneFound");
    expect(await commands.acknowledgeOnboardingSingleDevice(id, "1", null)).toEqual(refused);
    expect(await commands.acknowledgeOnboardingSingleDevice(id, asked.revision, "epoch")).toEqual(refused);
    const done = await unwrap(commands.acknowledgeOnboardingSingleDevice(id, asked.revision, null));
    expect(done.ready).toBe(true);
    expect(running).toEqual([true]);
    expect(await unwrap(commands.listOnboarding())).toEqual([]);
  });

  it("acknowledge the notice without a screen when asked to", async () => {
    const { commands } = await withSetup(fakeOnboarding(id, {}, { recoveryEpoch: "epoch" }));
    expect((await unwrap(commands.advanceOnboarding(id, true))).ready).toBe(true);
  });

  it("ask nobody about the people they follow", async () => {
    const follows = fakeOnboarding(id, { profile: "passed", follows: "needsInput" });
    const { commands } = await withSetup(follows);
    expect(statuses(await unwrap(commands.advanceOnboarding(id, true)))).toBe(
      "passed skipped passed passed passed passed",
    );
    const proposed = await withSetup({
      ...follows,
      proposal: fakeOnboardingProposal("follows", "1", { follows: [] }),
      steps: follows.steps.map((step) =>
        step.step === "follows" ? fakeOnboardingStep("follows", "needsInput", { actions: ["cancelRepair"] }) : step,
      ),
    });
    const advanced = await unwrap(proposed.commands.advanceOnboarding(id, true));
    expect(advanced.proposal).toBeNull();
    expect(advanced.ready).toBe(true);
  });

  it("stop at what the user decides", async () => {
    const { commands } = await withSetup(fakeOnboarding(id, { profile: "needsInput" }));
    const asked = await unwrap(commands.advanceOnboarding(id, true));
    expect(statuses(asked)).toBe("needsInput pending pending pending pending pending");
    expect(await commands.continueOnboardingWithout(id, "relays")).toEqual(refused);
    expect(statuses(await unwrap(commands.continueOnboardingWithout(id, "profile")))).toBe(
      "skipped passed passed passed needsInput pending",
    );
  });

  it("are tried again where it is offered, and on other relays", async () => {
    const { commands } = await withSetup(fakeOnboarding(id, { profile: "skipped", follows: "passed", relays: "retryableFailure" }));
    expect(await commands.retryOnboardingStep(id, "keyPackage")).toEqual(refused);
    const retried = await unwrap(commands.retryOnboardingStep(id, "relays"));
    expect(statuses(retried)).toBe("skipped passed passed passed needsInput pending");
    expect(await commands.setOnboardingDiscoveryRelays(id, [])).toEqual(refused);
    const searched = await unwrap(commands.searchOnboardingDefaultRelays(id));
    expect(BigInt(searched.revision)).toBeGreaterThan(BigInt(retried.revision));
    expect(statuses(searched)).toBe(statuses(retried));
  });
});

describe("a repair", () => {
  const relays = fakeOnboarding(id, { profile: "passed", follows: "passed", relays: "needsInput" });

  it("is approved at the revision and in the epoch it was seen in", async () => {
    const { commands } = await withSetup({ ...relays, recoveryEpoch: "epoch" });
    const proposed = await unwrap(commands.proposeOnboardingRelays(id, "relays", ["wss://a"], ["wss://a"]));
    expect(proposed.proposal).toMatchObject({ step: "relays", revision: proposed.revision, writeRelays: ["wss://a"] });
    expect(await commands.approveOnboardingRepair(id, "1", "epoch", false)).toEqual(refused);
    expect(await commands.approveOnboardingRepair(id, proposed.revision, null, false)).toEqual(refused);
    expect(await commands.approveOnboardingRepair(id, proposed.revision, "stale", false)).toEqual(refused);
    const approved = await unwrap(commands.approveOnboardingRepair(id, proposed.revision, "epoch", false));
    expect(approved.proposal).toBeNull();
    expect(approved.steps[2]?.status).toBe("passed");
    expect(await commands.approveOnboardingRepair(id, proposed.revision, "epoch", false)).toEqual(refused);
  });

  it("can be withdrawn", async () => {
    const { commands } = await withSetup(relays);
    expect(await commands.cancelOnboardingRepair(id)).toEqual(refused);
    await unwrap(commands.proposeOnboardingRecommendedRelays(id, "relays"));
    const withdrawn = await unwrap(commands.cancelOnboardingRepair(id));
    expect([withdrawn.proposal, withdrawn.steps[2]?.status]).toEqual([null, "needsInput"]);
  });

  it("of the recommended relays or the profile takes one press", async () => {
    const { commands } = await withSetup(relays);
    expect((await unwrap(commands.useOnboardingRecommendedRelays(id, "relays"))).steps[2]?.status).toBe("passed");
    const profile = await withSetup(fakeOnboarding(id, { profile: "needsInput" }));
    const saved = await unwrap(
      profile.commands.saveOnboardingProfile(id, {
        name: null,
        displayName: "Ada",
        about: null,
        picture: null,
        banner: null,
        nip05: null,
        lud16: null,
      }),
    );
    expect(saved.steps[0]?.status).toBe("passed");
  });

  it("from an inconclusive check waits for the user's word", async () => {
    const finding: OnboardingFinding = {
      issue: "discoveryIncomplete",
      endpoint: null,
      context: "recordDiscovery",
      purpose: "recordLookup",
      outcome: "unknown",
      declaredCapability: "none",
      actions: [],
      observedRevision: "1",
    };
    const { commands } = await withSetup({
      ...relays,
      steps: relays.steps.map((step) =>
        step.step === "relays" ? fakeOnboardingStep("relays", "needsInput", { findings: [finding] }) : step,
      ),
    });
    const kept = await unwrap(commands.useOnboardingRecommendedRelays(id, "relays"));
    expect(kept.proposal?.inconclusive).toBe(true);
    expect(await commands.approveOnboardingRepair(id, kept.revision, null, false)).toEqual(refused);
    const approved = await unwrap(commands.approveOnboardingRepair(id, kept.revision, null, true));
    expect(approved.steps[2]?.status).toBe("passed");
  });

  it("that is not offered is refused", async () => {
    const { commands } = await withSetup(fakeOnboarding(id));
    const step: OnboardingStep = "relays";
    expect(await commands.useOnboardingRecommendedRelays(id, step)).toEqual(refused);
    expect(await commands.proposeOnboardingRelayRepair(id, step)).toEqual(refused);
    expect(await commands.proposeOnboardingFollows(id, [])).toEqual(refused);
  });
});

describe("leaving a setup", () => {
  it("by cancelling signs the account out, and its key begins again at a higher revision", async () => {
    const { backend, commands } = await withSetup(fakeOnboarding(id, {}, { revision: "7" }));
    expect(await unwrap(commands.cancelOnboarding(id))).toEqual({ next: { type: "onboarding" } });
    expect((await unwrap(commands.listAccounts())).accounts[0]?.signedOut).toBe(true);
    expect(await unwrap(commands.onboardingSnapshot(id))).toBeNull();
    expect(await unwrap(commands.cancelOnboarding(id))).toEqual({ next: { type: "onboarding" } });
    const again = await unwrap(commands.beginOnboarding(key));
    expect(again.account.accountIdHex).toBe(id);
    expect(BigInt(again.snapshot?.revision ?? 0)).toBeGreaterThan(7n);
    expect(backend.calls("cancelOnboarding")).toHaveLength(2);
  });

  it("that is being cancelled only takes another cancel", async () => {
    const { commands } = await withSetup(fakeOnboarding(id, {}, { cancellationPending: true }));
    expect((await unwrap(commands.advanceOnboarding(id, true))).cancellationPending).toBe(true);
    expect(await commands.runOnboarding(id)).toEqual(refused);
    expect((await commands.cancelOnboarding(id)).status).toBe("ok");
  });

  it("that cannot be read resets it into a new epoch, with the user's consent", async () => {
    const { commands } = await withSetup("recoveryRequired");
    expect(await unwrap(commands.listOnboarding())).toEqual([{ accountIdHex: id, state: { type: "recoveryRequired" } }]);
    expect(await unwrap(commands.onboardingRecoveryRequired(id))).toBe(true);
    for (const answer of [
      commands.onboardingSnapshot(id),
      commands.runOnboarding(id),
      commands.cancelOnboarding(id),
      commands.recoverOnboarding(id, false),
    ]) {
      expect(await answer).toEqual(refused);
    }
    const recovered = await unwrap(commands.recoverOnboarding(id, true));
    expect(recovered.next).toEqual({ type: "onboarding" });
    expect(recovered.recoveryEpoch).toHaveLength(64);
    const again = await unwrap(commands.beginOnboarding(key));
    expect(again.snapshot?.recoveryEpoch).toBe(recovered.recoveryEpoch);
    expect(await commands.recoverOnboarding(id, true)).toEqual(refused);
  });
});

describe("following a setup", () => {
  it("brings every change until it is cancelled", async () => {
    const { backend, commands, scope } = await withSetup(fakeOnboarding(id));
    const seen: string[] = [];
    const stop = followSubscription<OnboardingSnapshot>(
      backend,
      (channel) => commands.openOnboarding(scope.scopeId, channel),
      {
        onSnapshot: (snapshot) => seen.push(statuses(snapshot).split(" ", 1)[0] ?? ""),
        onUpdate: (snapshot) => seen.push(statuses(snapshot).split(" ", 1)[0] ?? ""),
        onError: (error) => seen.push(String(error)),
      },
    );
    await expect.poll(() => seen).toEqual(["pending"]);
    await commands.advanceOnboarding(id, false);
    expect(seen.length).toBeGreaterThan(1);
    expect(new Set(seen.slice(1))).toEqual(new Set(["passed"]));
    await commands.cancelOnboarding(id);
    expect(backend.openSubscriptions()).toEqual([]);
    stop();
  });

  it("needs the active account's scope and a setup", async () => {
    const { backend, commands, scope } = await withSetup(null);
    const channel = backend.channel(() => undefined);
    expect(await commands.openOnboarding(scope.scopeId, channel)).toEqual(refused);
    expect(await commands.openOnboarding("0", channel)).toEqual({ status: "error", error: { code: "scopeClosed" } });
  });
});

describe("errors", () => {
  it("are typed, and an unknown account is one", async () => {
    const { commands } = createFakeBackend();
    const answer = await commands.advanceOnboarding("nobody", true);
    expect(answer).toEqual(fail({ code: "UnknownAccount", accountRef: "nobody" }));
    if (answer.status === "error") expectTypeOf(answer.error).toEqualTypeOf<OpenError>();
  });

  it("say that the runtime is closed", async () => {
    const backend = createFakeBackend();
    backend.setRuntimePhase("closed");
    expect(await backend.commands.listOnboarding()).toEqual({ status: "error", error: { code: "runtimeUnavailable" } });
  });
});
