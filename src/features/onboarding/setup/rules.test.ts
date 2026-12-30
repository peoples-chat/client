// SPDX-License-Identifier: AGPL-3.0-only
// Partly translated from White Noise: whitenoise-ios/whitenoise-iosTests/AccountSetupTests.swift
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { OnboardingAction, OnboardingFinding, OnboardingSnapshot, OnboardingStep } from "../../../backend/backend";
import { fakeOnboarding, fakeOnboardingProposal, fakeOnboardingStep, fakePeople } from "../../../backend/fake";
import type { SetupState } from "./accountSetup";
import { accountRelays, inboxRelays } from "./defaultRelays";
import { exampleNsec } from "./fakeSource";
import { normalizedNsec, pastedKey, protectedKey, readKey } from "./nsec";
import { profilePlan, profileToSave } from "./plans";
import {
  checkFailures,
  checkState,
  deviceNotice,
  findingLines,
  followsActions,
  header,
  needsCheckAgain,
  plainLine,
  stepToReview,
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
  return { ...snapshot, steps };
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
  ...change,
});

describe("a private key", () => {
  it("is a checksum-valid nsec, in either case and with space around it", () => {
    expect(normalizedNsec(exampleNsec)).toBe(exampleNsec);
    expect(normalizedNsec(`  ${exampleNsec}\n`)).toBe(exampleNsec);
    expect(normalizedNsec(exampleNsec.toUpperCase())).toBe(exampleNsec);
  });

  it("is nothing else", () => {
    const mistyped = exampleNsec.replace("vl029", "vl028");
    const others = ["", "nsec1", "nsec1notakey", mistyped, exampleNsec.slice(0, -1), `${exampleNsec}q`];
    const mixed = exampleNsec.replace("vl0", "VL0");
    const spaced = exampleNsec.replace("vl0", "v l0");
    for (const raw of [...others, mixed, spaced, fakePeople[0]?.npub ?? "", id, "x".repeat(5000)]) {
      expect(normalizedNsec(raw), raw).toBeNull();
    }
  });

  it("is put together again when it was copied over several lines", () => {
    expect(pastedKey(` nsec1vl029mgpsp\n  ${exampleNsec.slice(15)} `)).toBe(exampleNsec);
  });
});

describe("a password-protected copy of a key (#1010)", () => {
  /** NIP-49's example. */
  const copy =
    "ncryptsec1qgg9947rlpvqu76pj5ecreduf9jxhselq2nae2kghhvd5g7dgjtcxfqtd67p9m0w57lspw8gsq6yphnm8623nsl8xn9j4jdzz84zm3frztj3z7s35vpzmqf6ksu8r89qk5z2zxfmu5gv8th8wclt0h4p";

  it("is an ncryptsec of NIP-49's letters, wrapped, in either case, also after nostr:", () => {
    expect(protectedKey(copy)).toBe(copy);
    expect(protectedKey(`  ${copy.slice(0, 70)}\n${copy.slice(70)}\n`)).toBe(copy);
    expect(protectedKey(copy.toUpperCase())).toBe(copy);
    expect(protectedKey(`nostr:${copy}`)).toBe(copy);
  });

  it("is nothing else: whether it opens is the back end's to say", () => {
    const mixed = copy.replace("qgg9", "QGG9");
    const others = ["", "ncryptsec1", `ncryptsec1${"q".repeat(49)}`, `ncryptsec1${"q".repeat(301)}`, copy.replace("qgg", "qbg")];
    for (const raw of [...others, mixed, exampleNsec, fakePeople[0]?.npub ?? "", "https://example.com/menu", "x".repeat(5000)]) {
      expect(protectedKey(raw), raw).toBeNull();
    }
  });

  it("is told from a private key in what a code or a file holds", () => {
    expect(readKey(`${exampleNsec}\n`)).toEqual({ kind: "nsec", text: exampleNsec });
    expect(readKey(`nostr:${exampleNsec}`)).toEqual({ kind: "nsec", text: exampleNsec });
    expect(readKey(`${copy}\n`)).toEqual({ kind: "protected", text: copy });
    for (const other of [fakePeople[0]?.npub ?? "", `marmot://profile/${fakePeople[0]?.npub}`, "hello", ""]) {
      expect(readKey(other), other).toBeNull();
    }
  });
});

describe("the default relays shown", () => {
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

describe("a check", () => {
  it("tells apart what is asked of the user", () => {
    const of = (step: OnboardingStep, actions: OnboardingAction[], status: "needsInput" | "retryableFailure" = "needsInput") =>
      checkState(fakeOnboardingStep(step, status, { actions }));
    expect(of("profile", ["editProfile", "continueWithout"])).toBe("optionalReview");
    expect(of("profile", ["retry", "continueWithout"], "retryableFailure")).toBe("optionalReview");
    expect(of("profile", ["retry"], "retryableFailure")).toBe("requiredFix");
    expect(of("singleDevice", ["continueAnyway"])).toBe("acknowledgment");
    expect(of("singleDevice", ["retry"], "retryableFailure")).toBe("requiredFix");
    expect(of("relays", ["useRecommendedRelays", "continueWithout"])).toBe("requiredFix");
    expect(checkState(fakeOnboardingStep("relays", "waitingForSigner"))).toBe("requiredFix");
    for (const status of ["pending", "checking", "passed", "skipped"] as const) {
      expect(checkState(fakeOnboardingStep("relays", status))).toBe(status);
    }
  });

  it("is reviewed when it is the first unfinished one and nothing runs", () => {
    const snapshot = withStep("singleDevice", ["continueAnyway"]);
    expect(stepToReview(snapshot, false, true)).toBe("singleDevice");
    expect(stepToReview(snapshot, true, true)).toBeNull();
    expect(stepToReview(snapshot, false, false)).toBeNull();
    expect(stepToReview({ ...snapshot, ready: true }, false, true)).toBeNull();
    expect(stepToReview({ ...snapshot, cancellationPending: true }, false, true)).toBeNull();
    for (const status of ["checking", "pending"] as const) {
      const steps = snapshot.steps.map((it) => (it.step === "relays" ? fakeOnboardingStep("relays", status) : it));
      expect(stepToReview({ ...snapshot, steps }, false, true)).toBeNull();
    }
  });

  it("about this device has no row where devices are linked later, unless it needs the user", () => {
    const { steps } = withStep("singleDevice", ["continueAnyway"]);
    const shown = (links: boolean, review: OnboardingStep | null) =>
      visibleSteps(steps, links, review).some(({ step }) => step === "singleDevice");
    expect(shown(false, null)).toBe(true);
    expect(shown(true, null)).toBe(false);
    expect(shown(true, "singleDevice")).toBe(true);
  });

  it("that waits with nothing running is offered again", () => {
    const stalled = fakeOnboarding(id, { profile: "passed", follows: "checking" });
    expect(needsCheckAgain(state(stalled))).toBe(true);
    expect(needsCheckAgain(state(fakeOnboarding(id)))).toBe(true);
    for (const change of [
      { running: "advance" },
      { connected: false },
      { failure: "operation" },
      { cancelled: true },
    ] as Partial<SetupState>[]) {
      expect(needsCheckAgain(state(stalled, change))).toBe(false);
    }
    expect(needsCheckAgain(state(withStep("singleDevice", ["continueAnyway"])))).toBe(false);
    expect(needsCheckAgain(state({ ...stalled, ready: true }))).toBe(false);
    expect(needsCheckAgain(state({ ...stalled, cancellationPending: true }))).toBe(false);
  });
});

describe("the checklist's title", () => {
  const waiting = withStep("singleDevice", ["continueAnyway"]);
  const title = (snapshot: OnboardingSnapshot, change: Partial<SetupState> = {}) => header(state(snapshot, change)).title;

  it("says where the setup is", () => {
    expect(title(waiting)).toBe("onboarding.setup-more");
    expect(title(waiting, { running: "advance" })).toBe("onboarding.setup-checking");
    expect(title(waiting, { connected: false })).toBe("onboarding.setup-checking");
    expect(title(fakeOnboarding(id))).toBe("onboarding.setup-unfinished");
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
  it("name the address once, and leave out a relay that answered", () => {
    const retired = finding({ issue: "retiredRelay", endpoint: "wss://relay.example" });
    expect(
      findingLines([retired, retired, finding({ issue: "inspectionCompleted", endpoint: "wss://ok.example" }), finding()]),
    ).toEqual([
      { text: "onboarding.issue-retired-relay", address: "wss://relay.example" },
      { text: "onboarding.issue-unreachable" },
    ]);
  });

  it("show an address for what it is, and not all of a long one", () => {
    const endpoint = `\u{202e}wss://example.com\n${"a".repeat(1000)}`;
    const [line] = findingLines([finding({ endpoint })]);
    expect(line?.address).toMatch(/^wss:\/\/example\.coma+…$/);
    expect(line?.address?.length).toBeLessThanOrEqual(201);
    expect(plainLine("\u{200b}\n", 10)).toBeNull();
  });
});

describe("the notice about this device", () => {
  const now = 2_000_000_000;
  const at = (unixSeconds: number) => `day ${unixSeconds}`;
  const notice = (discovery: "noneFound" | "unknown" | "otherInstallationPossible", publishedAt: number[] = []) =>
    deviceNotice(
      {
        discovery,
        discoveryComplete: discovery === "noneFound",
        acknowledgedAt: null,
        otherPackages: publishedAt.map((value, index) => ({
          slotId: `slot-${index}`,
          keyPackageRefHex: null,
          eventIdHex: "0".repeat(64),
          publishedAt: value,
          expiresAt: null,
          usable: true,
          client: null,
        })),
      },
      at,
      now,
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

  it("names the latest day that is neither missing nor in the future", () => {
    const day = (dates: number[]) => notice("otherInstallationPossible", dates).finding?.values?.date;
    expect(day([1_700_000_000, 1_900_000_000, 2_100_000_000])).toBe("day 1900000000");
    expect(day([2_100_000_000])).toBeUndefined();
    expect(day([0])).toBeUndefined();
    expect(day([])).toBeUndefined();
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
