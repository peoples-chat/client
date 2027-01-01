// SPDX-License-Identifier: AGPL-3.0-only
// Partly translated from White Noise: whitenoise-ios/whitenoise-iosTests/AccountSetupTests.swift. The setup runs in the
// core (setup_tests.rs); here the screen's side of it, against the fake's copy.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandError, OnboardingSnapshot, SetupView } from "../../../backend/backend";
import {
  createFakeBackend,
  type FakeBackend,
  type FakeSetup,
  fakeAccount,
  fakeOnboarding,
  fakeOnboardingStep,
  fakePeople,
} from "../../../backend/fake";
import { type AccountSetup, createAccountSetup, isDurablyReady, opensByItself } from "./accountSetup";

const person = fakePeople[0];
if (!person) throw new Error("the fake knows nobody");
const id = person.accountIdHex;
const open: AccountSetup[] = [];
let backend: FakeBackend;

function start(snapshot: OnboardingSnapshot, linksDevices = false): AccountSetup {
  backend.setAccounts([fakeAccount(id, person?.npub ?? "", null)]);
  backend.setOnboarding(id, snapshot);
  const setup = createAccountSetup({ backend, account: { accountRef: id, accountIdHex: id }, snapshot, linksDevices });
  open.push(setup);
  return setup;
}

const settled = (setup: AccountSetup) =>
  expect.poll(() => setup.state()).toMatchObject({ connected: true, running: null });

async function connected(snapshot: OnboardingSnapshot, linksDevices = false) {
  const setup = start(snapshot, linksDevices);
  await setup.connect();
  await settled(setup);
  return setup;
}

const statuses = ({ steps }: OnboardingSnapshot) => steps.map(({ status }) => status).join(" ");
const asksForDevice = { profile: "passed", follows: "passed", relays: "passed", inboxRelays: "passed", singleDevice: "needsInput" } as const;
const singleDeviceNotice: FakeSetup["singleDeviceNotice"] = {
  discovery: "noneFound",
  otherPackages: [],
  discoveryComplete: true,
  acknowledgedAt: null,
};
const busy = { code: "StorageBusy", details: "" } as const;

beforeEach(() => {
  backend = createFakeBackend();
});

afterEach(() => {
  for (const setup of open.splice(0)) setup.suspend();
});

describe("following a setup", () => {
  it("runs the checks, and acknowledges nothing by itself", async () => {
    const setup = await connected(fakeOnboarding(id));
    expect(statuses(setup.state().snapshot)).toBe("passed passed passed passed needsInput pending");
    expect(backend.calls("advanceOnboarding")).toEqual([[id, false]]);
    expect(backend.calls("acknowledgeOnboardingSingleDevice")).toEqual([]);
  });

  it("acknowledges the notice where devices are linked afterwards", async () => {
    const setup = await connected(fakeOnboarding(id), true);
    expect(backend.calls("advanceOnboarding")).toEqual([[id, true]]);
    expect(isDurablyReady(setup.state().snapshot)).toBe(true);
    expect(setup.state().canFinish).toBe(true);
  });

  // #433 (UI spec U28): the chats open without a press unless the person was asked something.
  it("asks nobody when every check passes, so the chats open by themselves", async () => {
    const seen: boolean[] = [];
    const setup = start(fakeOnboarding(id), true);
    setup.subscribe(() => seen.push(setup.state().asked));
    await setup.connect();
    await settled(setup);
    expect(seen.every((asked) => !asked)).toBe(true);
    expect(opensByItself(setup.state())).toBe(true);
  });

  it("remembers that the person was asked, also once the step is done", async () => {
    const setup = await connected(fakeOnboarding(id));
    expect(setup.state().asked).toBe(true);
    expect(opensByItself(setup.state())).toBe(false);
    const { revision, recoveryEpoch } = setup.state().snapshot;
    await setup.send({ type: "acknowledge", revision, recoveryEpoch });
    expect(setup.state().canFinish).toBe(true);
    expect(opensByItself(setup.state())).toBe(false);
  });

  it("counts a failure as a question", async () => {
    backend.fail("advanceOnboarding", busy);
    const setup = start(fakeOnboarding(id), true);
    await setup.connect();
    await expect.poll(() => setup.state().failure).toBe("operation");
    expect(setup.state().asked).toBe(true);
  });

  it("shows no view older than the one it has", () => {
    const base = fakeOnboarding(id, {}, { revision: "10" });
    const setup = start(base);
    const view = (version: string, ready: boolean): SetupView => ({
      version,
      snapshot: { ...base, ready },
      settled: { ...base, ready },
      running: null,
      connected: false,
      cancelled: false,
      failure: null,
      waitsForPerson: false,
      canFinish: false,
      review: null,
      needsCheckAgain: false,
    });
    // As numbers: 2^53 is less than what comes after it.
    setup.apply(view("9007199254740993", true));
    expect(setup.state().snapshot.ready).toBe(true);
    setup.apply(view("9007199254740992", false));
    expect(setup.state().snapshot.ready).toBe(true);
  });

  it("shows what is heard meanwhile", async () => {
    const setup = await connected(fakeOnboarding(id, asksForDevice));
    const { snapshot } = setup.state();
    backend.setOnboarding(id, { ...snapshot, revision: "50", steps: snapshot.steps.map((it) => fakeOnboardingStep(it.step, "passed")), ready: true });
    expect(setup.state().canFinish).toBe(true);
  });

  it("says when the checks cannot be loaded, and loads them on request", async () => {
    const setup = start(fakeOnboarding(id, asksForDevice));
    backend.fail("activateAccountScope", busy);
    await setup.connect();
    expect(setup.state()).toMatchObject({ connected: false, connectionFailed: true, failure: "loadChecks" });
    await setup.connect();
    await settled(setup);
    expect(setup.state()).toMatchObject({ connectionFailed: false, failure: null });
  });

  it("says when the updates stopped", async () => {
    const setup = await connected(fakeOnboarding(id, asksForDevice));
    const [subscription] = backend.openSubscriptions();
    backend.failSubscription(subscription?.subId ?? "", busy);
    expect(setup.state()).toMatchObject({ connected: false, connectionFailed: true, failure: "updatesStopped" });
    // What comes after all is heard again.
    const shown = setup.state();
    backend.sendUpdate(subscription?.subId ?? "", {
      version: "900",
      snapshot: shown.snapshot,
      settled: shown.snapshot,
      running: null,
      connected: true,
      cancelled: false,
      failure: null,
      waitsForPerson: true,
      canFinish: false,
      review: null,
      needsCheckAgain: false,
    } satisfies SetupView);
    expect(setup.state()).toMatchObject({ connected: true, connectionFailed: false, failure: null });
  });

  it("is let go of for the background without a failure", async () => {
    const setup = await connected(fakeOnboarding(id, asksForDevice));
    setup.suspend();
    expect(setup.state()).toMatchObject({ connected: false, connectionFailed: false, running: null, failure: null });
    await expect.poll(() => backend.openSubscriptions()).toEqual([]);
    expect(await setup.send({ type: "advance" })).toBe(false);
    await setup.connect();
    await settled(setup);
  });

  it("checks again after what an earlier connection sent", async () => {
    const setup = await connected(fakeOnboarding(id, asksForDevice));
    const advanced = backend.calls("advanceOnboarding").length;
    const gate = backend.hold("retryOnboardingStep");
    const sent = setup.send({ type: "retry", step: "singleDevice" });
    setup.suspend();
    await setup.connect();
    await expect.poll(() => setup.state()).toMatchObject({ connected: true, running: "advance" });
    expect(backend.calls("advanceOnboarding")).toHaveLength(advanced);
    gate.release();
    expect(await sent).toBe(false);
    await settled(setup);
    expect(backend.calls("advanceOnboarding")).toHaveLength(advanced + 1);
  });
});

describe("a command", () => {
  it("is sent one at a time, then the checks go on", async () => {
    const setup = await connected(fakeOnboarding(id, { profile: "needsInput" }));
    const gate = backend.hold("continueOnboardingWithout");
    const first = setup.send({ type: "skip", step: "profile" });
    expect(await setup.send({ type: "skip", step: "profile" })).toBe(false);
    gate.release();
    expect(await first).toBe(true);
    expect(backend.calls("continueOnboardingWithout")).toEqual([[id, "profile"]]);
    expect(backend.calls("advanceOnboarding")).toHaveLength(2);
    expect(statuses(setup.state().snapshot)).toBe("skipped passed passed passed needsInput pending");
  });

  it("leaves a step's screen on what it started from", async () => {
    const setup = await connected(fakeOnboarding(id, { profile: "needsInput" }));
    const before = setup.state().snapshot;
    const gate = backend.hold("retryOnboardingStep");
    const sent = setup.send({ type: "retry", step: "profile" });
    const passing = { ...before, revision: "30", steps: before.steps.map((it) => fakeOnboardingStep(it.step, "retryableFailure")) };
    backend.setOnboarding(id, passing);
    expect(setup.state().snapshot.revision).toBe("30");
    expect(setup.state().settled).toEqual(before);
    gate.release();
    await sent;
    expect(setup.state().settled).toEqual(setup.state().snapshot);
  });

  it("carries the consent of the snapshot that was shown", async () => {
    const setup = await connected(fakeOnboarding(id, asksForDevice, { recoveryEpoch: "epoch", singleDeviceNotice }));
    const { revision, recoveryEpoch } = setup.state().snapshot;
    expect(await setup.send({ type: "acknowledge", revision, recoveryEpoch })).toBe(true);
    expect(backend.calls("acknowledgeOnboardingSingleDevice")).toEqual([[id, revision, "epoch"]]);
    expect(setup.state().canFinish).toBe(true);
  });

  it("that is refused changes nothing and is not repeated", async () => {
    const setup = await connected(fakeOnboarding(id, asksForDevice));
    const advanced = backend.calls("advanceOnboarding").length;
    const approve = { type: "approve", revision: "0", recoveryEpoch: null, acceptsInconclusiveCheck: false } as const;
    expect(await setup.send(approve)).toBe(false);
    expect(setup.state()).toMatchObject({ failure: "settingsChanged", connected: true, running: null });
    expect(backend.calls("approveOnboardingRepair")).toHaveLength(1);
    expect(backend.calls("advanceOnboarding")).toHaveLength(advanced);
    expect(await setup.send({ type: "retry", step: "singleDevice" })).toBe(true);
    expect(setup.state().failure).toBeNull();
  });

  it("fails by what it answers", async () => {
    const setup = await connected(fakeOnboarding(id, asksForDevice));
    backend.fail("retryOnboardingStep", { code: "EventTooLarge", artifact: "other", sizeClass: "over4Mib" } as CommandError);
    expect(await setup.send({ type: "retry", step: "singleDevice" })).toBe(false);
    expect(setup.state().failure).toBe("tooLarge");
    backend.fail("retryOnboardingStep", { code: "Publish", details: "" } as CommandError);
    expect(await setup.send({ type: "retry", step: "singleDevice" })).toBe(false);
    expect(setup.state().failure).toBe("operation");
  });

  it("uses the default relays in one press, unless the check was inconclusive", async () => {
    const relays = fakeOnboarding(id, { profile: "passed", follows: "passed", relays: "needsInput" });
    const setup = await connected(relays);
    expect(await setup.send({ type: "useDefaults", step: "relays" })).toBe(true);
    expect(backend.calls("useOnboardingRecommendedRelays")).toEqual([[id, "relays"]]);
    expect(setup.state().snapshot.proposal).toBeNull();
    setup.suspend();

    const steps = relays.steps.map((it) =>
      it.step === "relays"
        ? fakeOnboardingStep("relays", "needsInput", {
            findings: [
              {
                issue: "unreachable",
                endpoint: "wss://a.example",
                context: "recordDiscovery",
                purpose: "recordLookup",
                outcome: "failure",
                declaredCapability: "none",
                actions: [],
                observedRevision: null,
              },
            ],
          })
        : it,
    );
    // MDK's revisions only grow.
    const unsure = await connected({ ...relays, steps, revision: "100" });
    expect(await unsure.send({ type: "useDefaults", step: "relays" })).toBe(true);
    const { snapshot } = unsure.state();
    expect(snapshot.proposal?.inconclusive).toBe(true);
    const consent = { revision: snapshot.revision, recoveryEpoch: snapshot.recoveryEpoch };
    expect(await unsure.send({ type: "approve", ...consent, acceptsInconclusiveCheck: false })).toBe(false);
    expect(await unsure.send({ type: "approve", ...consent, acceptsInconclusiveCheck: true })).toBe(true);
    expect(statuses(unsure.state().snapshot)).toBe("passed passed passed passed needsInput pending");
  });
});

describe("leaving", () => {
  it("cancels, and says where the app goes", async () => {
    const setup = await connected(fakeOnboarding(id, asksForDevice));
    expect(await setup.cancel()).toEqual({ type: "onboarding" });
    expect(setup.state()).toMatchObject({ cancelled: true, running: null, failure: null });
    expect(backend.openSubscriptions()).toEqual([]);
    expect(await setup.cancel()).toBeNull();
    expect(backend.calls("cancelOnboarding")).toHaveLength(1);
  });

  it("is refused while a command runs", async () => {
    const setup = await connected(fakeOnboarding(id, asksForDevice));
    const gate = backend.hold("retryOnboardingStep");
    const sent = setup.send({ type: "retry", step: "singleDevice" });
    expect(await setup.cancel()).toBeNull();
    expect(backend.calls("cancelOnboarding")).toEqual([]);
    gate.release();
    await sent;
  });

  it("that fails can be tried again", async () => {
    const setup = await connected(fakeOnboarding(id, asksForDevice));
    backend.fail("cancelOnboarding", busy);
    expect(await setup.cancel()).toBeNull();
    expect(setup.state()).toMatchObject({ failure: "closeSignIn", cancelled: false, running: null });
    expect(await setup.cancel()).toEqual({ type: "onboarding" });
  });

  it("goes on when it was interrupted, rather than the checks", async () => {
    const setup = start(fakeOnboarding(id, asksForDevice, { cancellationPending: true }));
    await setup.connect();
    await expect.poll(() => setup.state().cancelled).toBe(true);
    expect(backend.calls("advanceOnboarding")).toEqual([]);
    expect(backend.calls("cancelOnboarding")).toEqual([[id]]);
  });
});

describe("opening the chats", () => {
  it("waits until it can, and stays when it could not", async () => {
    const setup = await connected(fakeOnboarding(id, asksForDevice, { singleDeviceNotice }));
    const enter = vi.fn(async () => {});
    expect(await setup.finish(enter)).toBe(false);
    expect(enter).not.toHaveBeenCalled();
    const { revision, recoveryEpoch } = setup.state().snapshot;
    await setup.send({ type: "acknowledge", revision, recoveryEpoch });
    enter.mockRejectedValueOnce(new Error("no"));
    expect(await setup.finish(enter)).toBe(false);
    expect(setup.state()).toMatchObject({ opening: false, failure: "refreshAccounts" });
    await setup.connect();
    await settled(setup);
    expect(await setup.finish(enter)).toBe(true);
    expect(setup.state().opening).toBe(true);
  });
});
