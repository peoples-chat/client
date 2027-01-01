// SPDX-License-Identifier: AGPL-3.0-only
// Partly translated from White Noise: whitenoise-ios/whitenoise-iosTests/AccountSetupTests.swift
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { OnboardingAction, OnboardingFinding, OnboardingSnapshot, OnboardingStep } from "../../../backend/backend";
import { fakeOnboarding, fakeOnboardingProposal, fakeOnboardingStep, fakePeople } from "../../../backend/fake";
import type { SetupState } from "./accountSetup";
import { accountRelays, inboxRelays } from "../../../backend/fake/relays";
import { exampleNsec } from "./fakeSource";
import { pastedKey } from "./nsec";
import { profilePlan, profileToSave } from "./plans";
import {
  checkFailures,
  deviceNotice,
  findingLines,
  followsActions,
  header,
  plainLine,
  visibleSteps,
} from "./presentation";

const id = fakePeople[0]?.accountIdHex ?? "";

const finding = (change: Partial<OnboardingFinding> = {}): OnboardingFinding => ({
  issue: "unreachable",
  endpoint: null,
  context: "unknown",
  purpose: "unknown",
  outcome: "unknown",
  declaredCapability: "none",
  actions: [],
  observedRevision: null,
  ...change,
});

function withStep(
  step: OnboardingStep,
  actions: OnboardingAction[],
  change: Partial<OnboardingSnapshot> = {},
  findings: OnboardingFinding[] = [],
  status: "needsInput" | "retryableFailure" = "needsInput",
): OnboardingSnapshot {
  const snapshot = fakeOnboarding(id, {}, change);
  let before = true;
  const steps = snapshot.steps.map((it) => {
    if (it.step === step) {
      before = false;
      return fakeOnboardingStep(step, status, { actions, findings });
    }
    return before ? fakeOnboardingStep(it.step, "passed") : it;
  });
  // Through the fake again, which adds what the core does for these steps.
  return fakeOnboarding(id, {}, { ...change, steps });
}

const state = (snapshot: OnboardingSnapshot, change: Partial<SetupState> = {}): SetupState => ({
  snapshot,
  settled: snapshot,
  running: null,
  connected: true,
  connectionFailed: false,
  cancelled: false,
  opening: false,
  failure: null,
  reviewing: null,
  // As after a step was reviewed; #433's tests say when nobody was asked.
  asked: true,
  waitsForPerson: false,
  canFinish: false,
  review: null,
  needsCheckAgain: false,
  ...change,
});

// What a text of the key form is, is the core's to say (core/crates/domain/src/identity/onboarding/key_input.rs).
describe("a private key", () => {
  it("is put together again when it was copied over several lines", () => {
    expect(pastedKey(` nsec1vl029mgpsp\n  ${exampleNsec.slice(15)} `)).toBe(exampleNsec);
  });
});

describe("the fake's default relays", () => {
  it("are those the back end uses", () => {
    const rust = readFileSync("core/crates/marmot/src/runtime/deployment.rs", "utf8");
    const list = (name: string) => {
      const body = new RegExp(`pub const ${name}: \\[&str; \\d+\\] = \\[([^\\]]*)\\]`).exec(rust)?.[1] ?? "";
      return [...body.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    };
    expect(list("INBOX_RELAYS")).toEqual(inboxRelays);
    expect(list("ACCOUNT_RELAYS")).toEqual(accountRelays);
    expect(inboxRelays.length).toBeGreaterThan(0);
  });
});

// How a check is shown, which one is reviewed and when the checks stopped is the core's to say
// (core/crates/domain/src/identity/onboarding/plans.rs).
describe("a check", () => {
  it("about this device has no row where devices are linked later, unless it needs the user", () => {
    const { steps } = withStep("singleDevice", ["continueAnyway"]);
    const shown = (links: boolean, review: OnboardingStep | null) =>
      visibleSteps(steps, links, review).some(({ step }) => step === "singleDevice");
    expect(shown(false, null)).toBe(true);
    expect(shown(true, null)).toBe(false);
    expect(shown(true, "singleDevice")).toBe(true);
  });
});

describe("the checklist's title", () => {
  const waiting = withStep("singleDevice", ["continueAnyway"]);
  const title = (snapshot: OnboardingSnapshot, change: Partial<SetupState> = {}) => header(state(snapshot, change)).title;

  it("says where the setup is", () => {
    expect(title(waiting, { review: "singleDevice" })).toBe("onboarding.setup-more");
    expect(title(waiting, { running: "advance" })).toBe("onboarding.setup-checking");
    expect(title(fakeOnboarding(id), { needsCheckAgain: true })).toBe("onboarding.setup-unfinished");
    expect(header(state({ ...waiting, ready: true }))).toEqual({
      title: "onboarding.setup-ready",
      text: "onboarding.setup-ready-text",
    });
    expect(header(state({ ...waiting, ready: true }, { opening: true })).text).toBe("onboarding.setup-opening");
  });

  // #433: when nobody was asked anything, the chats open without a press.
  it("says the chats are opening once every check passed and nobody was asked", () => {
    expect(header(state({ ...waiting, ready: true }, { asked: false }))).toEqual({
      title: "onboarding.setup-ready",
      text: "onboarding.setup-opening",
    });
    expect(title(waiting, { asked: false, running: "advance" })).toBe("onboarding.setup-checking");
  });

  it("never says that chats are ready while the sign-in is cancelled", () => {
    const closing = { ...waiting, ready: true, cancellationPending: true };
    expect(title(closing)).toBe("onboarding.setup-closing");
    expect(title({ ...waiting, ready: true }, { running: "cancel" })).toBe("onboarding.setup-closing");
    expect(title(closing, { cancelled: true })).toBe("onboarding.setup-cancelled");
  });

  it("keeps the failure's explanation", () => {
    expect(header(state({ ...waiting, ready: true }, { failure: "closeSignIn" }))).toEqual({
      title: "onboarding.setup-not-closed",
      text: "onboarding.setup-close-failed",
    });
    expect(header(state({ ...waiting, ready: true }, { failure: "refreshAccounts" }))).toEqual({
      title: "onboarding.setup-not-continued",
      text: "onboarding.setup-refresh-failed",
    });
  });
});

describe("findings", () => {
  it("name the issue, and the address where there is one", () => {
    expect(
      findingLines([
        { issue: "retiredRelay", address: "wss://relay.example" },
        { issue: "unreachable", address: null },
      ]),
    ).toEqual([
      { text: "onboarding.issue-retired-relay", address: "wss://relay.example" },
      { text: "onboarding.issue-unreachable" },
    ]);
  });

  it("show an address for what it is, and not all of a long one", () => {
    const line = plainLine(`\u{202e}wss://example.com\n${"a".repeat(1000)}`, 200);
    expect(line).toMatch(/^wss:\/\/example\.coma+…$/);
    expect(line?.length).toBeLessThanOrEqual(201);
    expect(plainLine("\u{200b}\n", 10)).toBeNull();
  });
});

describe("the notice about this device", () => {
  const at = (unixSeconds: number) => `day ${unixSeconds}`;
  type Discovery = "noneFound" | "unknown" | "otherInstallationPossible";
  const notice = (discovery: Discovery, otherPublishedAt: number | null = null) =>
    deviceNotice(
      {
        discovery,
        discoveryComplete: discovery === "noneFound",
        acknowledgedAt: null,
        otherPackages: [],
        otherPublishedAt,
      },
      at,
    );

  it("asks to go on, or to go on anyway when something is or may be there", () => {
    expect(notice("noneFound").action).toBe("onboarding.continue");
    expect(notice("unknown").action).toBe("onboarding.continue-anyway");
    expect(notice("otherInstallationPossible").action).toBe("onboarding.continue-anyway");
    expect(deviceNotice(null, at).action).toBe("onboarding.continue-anyway");
  });

  it("states what was found, and speaks of separate chats only where another app may exist", () => {
    expect(notice("noneFound")).toMatchObject({ finding: { text: "onboarding.device-none" }, explanation: [] });
    const unchecked = ["onboarding.device-if-other"];
    expect(notice("unknown")).toMatchObject({ finding: { text: "onboarding.device-unknown" }, explanation: unchecked });
    expect(deviceNotice(null, at)).toMatchObject({ finding: null, explanation: unchecked });
    expect(notice("otherInstallationPossible").explanation).toEqual([
      "onboarding.device-separate",
      "onboarding.device-new-chats",
    ]);
  });

  // Which day that is, is the core's to say (plans.rs).
  it("names the day another installation published, where there is one", () => {
    expect(notice("otherInstallationPossible", 1_900_000_000).finding).toEqual({
      text: "onboarding.device-other-dated",
      values: { date: "day 1900000000" },
    });
    expect(notice("otherInstallationPossible").finding).toEqual({ text: "onboarding.device-other" });
  });

  it("explains a failed check, also when nothing explains it", () => {
    const failed = (findings: OnboardingFinding[]) => fakeOnboardingStep("singleDevice", "retryableFailure", { findings });
    expect(checkFailures(failed([finding()]), true)).toEqual([{ text: "onboarding.issue-unreachable" }]);
    expect(checkFailures(failed([]), true)).toEqual([{ text: "onboarding.setup-step-failed" }]);
    expect(checkFailures(failed([]), false)).toEqual([{ text: "onboarding.setup-cannot-continue" }]);
    expect(checkFailures(fakeOnboardingStep("singleDevice", "needsInput"), true)).toEqual([]);
    expect(checkFailures(fakeOnboardingStep("keyPackage", "waitingForSigner"), false)).toHaveLength(1);
    expect(checkFailures(fakeOnboardingStep("singleDevice", "waitingForSigner"), false)).toEqual([]);
  });
});

describe("the people the user follows", () => {
  it("are gone on without; editing them is not offered", () => {
    expect(followsActions(["editFollows", "cancelOnboarding"])).toEqual([]);
    expect(followsActions(["continueWithout", "retry", "cancelRepair"])).toEqual(["retry", "skip", "cancelRepair"]);
  });
});

describe("the profile", () => {
  const profile = { name: "alex", displayName: "Alex", about: "Hi", picture: "https://x.example/a.jpg", banner: "b", nip05: "n", lud16: "l" };
  const proposal = fakeOnboardingProposal("profile", "1", { profile });

  it("is a form where it can be edited", () => {
    expect(profilePlan(withStep("profile", ["retry", "editProfile", "continueWithout"]))).toMatchObject({
      primary: "save",
      canSkip: true,
      canDiscard: false,
      profile: null,
      title: "onboarding.profile-add",
      lines: ["onboarding.profile-add-text"],
    });
  });

  it("is reviewed before it is shared, and can be discarded", () => {
    expect(profilePlan(withStep("profile", ["approveRepair", "cancelRepair"], { proposal }))).toMatchObject({
      primary: "save",
      canSkip: false,
      canDiscard: true,
      profile,
      title: "onboarding.profile-review",
    });
  });

  it("only finishes a publication that was begun", () => {
    expect(profilePlan(withStep("profile", ["retry", "continueWithout"], { proposal }))).toMatchObject({
      interrupted: true,
      primary: "retry",
      canSkip: false,
      profile,
      title: "onboarding.profile-interrupted",
    });
    expect(profilePlan(withStep("profile", ["cancelOnboarding"], { proposal }))).toMatchObject({
      primary: null,
      lines: ["onboarding.setup-cannot-continue"],
    });
  });

  it("that could not be looked up says why, and is not edited", () => {
    const plan = (issue: OnboardingFinding["issue"], actions: OnboardingAction[]) =>
      profilePlan(withStep("profile", actions, {}, [finding({ issue })], "retryableFailure"));
    expect(plan("timedOut", ["retry", "continueWithout"])).toMatchObject({
      primary: "retry",
      title: "onboarding.profile-not-loaded",
      lines: ["onboarding.profile-timed-out", "onboarding.profile-retry-or-skip"],
    });
    expect(plan("missing", ["retry"]).lines).toEqual(["onboarding.profile-failed", "onboarding.profile-retry"]);
  });

  it("has nothing to do with a proposal for another step", () => {
    const relays = fakeOnboardingProposal("relays", "1");
    expect(profilePlan(withStep("profile", ["editProfile", "continueWithout"], { proposal: relays }))).toMatchObject({
      interrupted: false,
      primary: "save",
      profile: null,
    });
  });

  it("is saved with the name for both spellings, and with what the form does not show", () => {
    expect(profileToSave(" Al\u{202e}ex ", " Hello ", profile)).toEqual({
      ...profile,
      name: "Alex",
      displayName: "Alex",
      about: "Hello",
    });
    expect(profileToSave("Alex", "  ", null)?.about).toBeNull();
    expect(profileToSave("\u{200b} ", "Hello", profile)).toBeNull();
  });
});
