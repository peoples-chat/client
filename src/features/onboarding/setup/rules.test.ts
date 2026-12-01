// SPDX-License-Identifier: AGPL-3.0-only
// Partly translated from White Noise: whitenoise-ios/whitenoise-iosTests/AccountSetupTests.swift
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { OnboardingAction, OnboardingFinding, OnboardingSnapshot, OnboardingStep } from "../../../backend/backend";
import { fakeOnboarding, fakeOnboardingProposal, fakeOnboardingStep, fakePeople } from "../../../backend/fake";
import type { SetupState } from "./accountSetup";
import { accountRelays, inboxRelays } from "./defaultRelays";
import { exampleNsec } from "./fakeSource";
import { normalizedNsec, pastedKey } from "./nsec";
import { isValidRelayProposal, profilePlan, profileToSave, relayFailure, relayFindingLines, relayHost, relayPlan } from "./plans";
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

describe("the default relays shown", () => {
  it("are those the back end uses", () => {
    const rust = readFileSync("src-tauri/src/runtime/deployment.rs", "utf8");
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

describe("a relay step", () => {
  const proposal = (step: "relays" | "inboxRelays", readRelays: string[], writeRelays: string[], inconclusive = false) =>
    fakeOnboardingProposal(step, "1", { readRelays, writeRelays, inconclusive });

  it("offers the defaults, and says what they add before it adds them", () => {
    const plan = relayPlan(withStep("relays", ["retry", "editDiscoveryRelays", "useRecommendedRelays", "editRelays"]), "relays");
    expect(plan).toMatchObject({
      primary: "defaults",
      secondary: [],
      title: "onboarding.relays-set-up",
      publication: "onboarding.relays-adds",
    });
    expect(plan.list?.entries.map(({ address }) => address)).toEqual(accountRelays);
    expect(plan.list?.entries[0]?.role).toBe("onboarding.relay-read-write");
    const inbox = relayPlan(withStep("inboxRelays", ["useRecommendedRelays"]), "inboxRelays");
    expect(inbox).toMatchObject({ primary: "defaults", publication: "onboarding.inbox-adds", title: "onboarding.inbox-yours" });
    expect(inbox.list?.entries).toEqual(inboxRelays.map((address) => ({ address, role: null })));
  });

  it("searches the defaults where they are not to be used, and keeps the broader search on offer", () => {
    const plan = relayPlan(withStep("relays", ["retry", "editDiscoveryRelays"], {}, [], "retryableFailure"), "relays");
    expect(plan).toMatchObject({
      primary: "searchDefaults",
      secondary: ["retry"],
      title: "onboarding.relays-not-found",
      publication: "onboarding.relays-search-explained",
    });
    expect(plan.list?.entries.map(({ address }) => address)).toEqual(inboxRelays);
    expect(relayPlan(withStep("relays", ["retry"]), "relays")).toMatchObject({ primary: "retry", secondary: [], list: null });
  });

  it("shows a proposal before it is saved, with what each relay is for", () => {
    const given = proposal("relays", ["wss://a.example", "wss://b.example"], ["wss://b.example", "wss://c.example"], true);
    const plan = relayPlan(withStep("relays", ["approveRepair", "cancelRepair"], { proposal: given }), "relays");
    expect(plan).toMatchObject({
      primary: "approve",
      secondary: ["discard"],
      inconclusive: true,
      publication: "onboarding.relays-replaces",
      title: "onboarding.relays-review",
    });
    expect(plan.list?.entries).toEqual([
      { address: "wss://a.example", role: "onboarding.relay-read" },
      { address: "wss://b.example", role: "onboarding.relay-read-write" },
      { address: "wss://c.example", role: "onboarding.relay-write" },
    ]);
  });

  it("approves nothing that cannot be shown for what it is", () => {
    const safe = "wss://safe.example";
    expect(isValidRelayProposal(proposal("relays", [], [safe]))).toBe(true);
    expect(isValidRelayProposal(proposal("inboxRelays", [safe], []))).toBe(true);
    for (const unsafe of [
      "ws://relay.example",
      "https://relay.example",
      "wss://user@relay.example",
      "wss://127.0.0.1",
      "wss://localhost",
      "wss://relay.example/\u{202E}host",
      "wss://relay.example/\n",
    ]) {
      expect(isValidRelayProposal(proposal("relays", [safe], [safe, unsafe])), unsafe).toBe(false);
    }
    expect(isValidRelayProposal(proposal("relays", [safe], []))).toBe(false);
    expect(isValidRelayProposal(proposal("inboxRelays", [safe], [safe]))).toBe(false);
    expect(isValidRelayProposal(proposal("inboxRelays", [], []))).toBe(false);
    const many = Array.from({ length: 17 }, (_, index) => `wss://relay${index}.example`);
    expect(isValidRelayProposal(proposal("relays", many.slice(0, 16), many.slice(0, 16)))).toBe(true);
    expect(isValidRelayProposal(proposal("relays", many.slice(0, 16), many.slice(16)))).toBe(false);

  });

  it("takes a relay at a public IPv6 address, and at no other one", () => {
    const accepts = (address: string) => isValidRelayProposal(proposal("relays", [], [address]));
    for (const host of [
      "2606:4700:4700::1111",
      "2606:4700:4700:0:0:0:0:1111",
      "2A00:1450:4001:800::200e",
      "::ffff:8.8.8.8",
      "::8.8.8.8",
      "::ffff:0:8.8.8.8",
      "64:ff9b::8.8.8.8",
      "2002:808:808::1",
      "2001:0:808:808::f7f7:f7f7",
      "2001:1::1",
      "2001:3::1",
      "2001:4:112::1",
      "2001:20::1",
      "2001:30::1",
      "2001:200::1",
    ]) {
      expect(accepts(`wss://[${host}]`), host).toBe(true);
      expect(accepts(`wss://[${host}]:7777/path`), host).toBe(true);
    }
    for (const host of [
      "::",
      "::1",
      "0:0:0:0:0:0:0:1",
      "::ffff:127.0.0.1",
      "::ffff:c0a8:1",
      "::10.0.0.1",
      "::ffff:0:10.0.0.1",
      "64:ff9b::192.168.0.1",
      "64:ff9b:1::1",
      "2002:7f00:1::",
      "2001:0:7f00:1::f7f7:f7f7",
      "2001:0:808:808::80ff:fffe",
      "2001:1::4",
      "2001:db8::1",
      "2001:100::1",
      "3fff::1",
      "5f00::1",
      "100::1",
      "100:0:0:1::1",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "febf::1",
      "fec0::1",
      "ff02::1",
      "fe80::1%25en0",
      "not an address",
    ]) {
      expect(accepts(`wss://[${host}]`), host).toBe(false);
    }
    expect(accepts("wss://[2606:4700:4700::1111")).toBe(false);
    expect(accepts("wss://user@[2606:4700:4700::1111]")).toBe(false);
    // Nor an IPv4 address in a spelling that hides it, be it a public one.
    for (const host of ["134744072", "0x8.8.8.8", "010.0.0.1", "0x7f.1"]) expect(accepts(`wss://${host}`), host).toBe(false);
    for (const address of ["wss:relay.example", "wss:///relay.example", "wss://", "wss://\\relay.example"]) {
      expect(accepts(address), address).toBe(false);
    }
  });

  it("takes an address of at most 2048 bytes", () => {
    const start = "wss://relay.example/";
    const accepts = (address: string) => isValidRelayProposal(proposal("relays", [], [address]));
    expect(accepts(start + "a".repeat(2048 - start.length))).toBe(true);
    expect(accepts(start + "a".repeat(2049 - start.length))).toBe(false);
    // Bytes, not characters.
    expect(accepts(start + "é".repeat((2048 - start.length) / 2))).toBe(true);
    expect(accepts(start + "é".repeat((2048 - start.length) / 2 + 1))).toBe(false);
  });

  describe("that can only be discarded", () => {
    const discardable = (given: ReturnType<typeof proposal>, step: "relays" | "inboxRelays" = "relays") =>
      relayPlan(withStep(step, ["approveRepair", "cancelRepair"], { proposal: given }), step);
    const repaired = (mode: "manualReview" | "removalOnly", writeRelays = ["wss://a.example"]) => ({
      ...proposal("relays", [], writeRelays),
      relayRepair: {
        mode,
        originalEventId: "e",
        originalContent: "",
        proposedContent: "",
        beforeTags: [],
        afterTags: [],
        changes: [],
      },
    });
    const onlyDiscard = { primary: null, secondary: ["discard"], stuck: false, publication: null };

    it("says that its addresses are invalid", () => {
      expect(discardable(proposal("relays", ["ws://relay.example"], ["wss://safe.example"]))).toMatchObject({
        ...onlyDiscard,
        isProblem: true,
        confirmsDiscard: true,
        title: "onboarding.relays-check-addresses",
        lines: [{ text: "onboarding.relays-invalid-text" }],
      });
      expect(discardable(proposal("inboxRelays", ["ws://relay.example"], []), "inboxRelays")).toMatchObject({
        ...onlyDiscard,
        isProblem: true,
        title: "onboarding.relays-attention",
        lines: [{ text: "onboarding.inbox-invalid-text" }],
      });
    });

    it("says that a manual review has nothing to save, and has no change to lose", () => {
      expect(discardable(repaired("manualReview"))).toMatchObject({
        ...onlyDiscard,
        isProblem: false,
        confirmsDiscard: false,
        title: "onboarding.relays-manual",
        lines: [{ text: "onboarding.relays-manual-text" }],
      });
    });

    it("does not call a repair of single entries invalid, but leaves saving it to its own screen", () => {
      expect(discardable(repaired("removalOnly"))).toMatchObject({
        ...onlyDiscard,
        isProblem: false,
        title: "onboarding.relays-review",
        lines: [{ text: "onboarding.relays-repair-text" }],
      });
      expect(discardable(repaired("removalOnly", ["ws://a.example"])).title).toBe("onboarding.relays-check-addresses");
    });

    it("is a dead end when it cannot be discarded either", () => {
      const given = repaired("manualReview");
      expect(relayPlan(withStep("relays", ["cancelOnboarding"], { proposal: given }), "relays")).toMatchObject({
        primary: null,
        secondary: [],
        stuck: true,
        lines: [{ text: "onboarding.setup-cannot-continue" }],
      });
    });
  });

  it("only finishes a publication that was begun, and else says that there is no way on", () => {
    const begun = { proposal: proposal("relays", [], ["wss://a.example"]) };
    expect(relayPlan(withStep("relays", ["retry"], begun), "relays")).toMatchObject({
      primary: "retry",
      title: "onboarding.relays-interrupted",
      lines: [{ text: "onboarding.relays-interrupted-text" }],
    });
    const stuck = relayPlan(withStep("relays", ["cancelOnboarding"], begun), "relays");
    expect(stuck.primary).toBeNull();
    expect(stuck.lines.map(({ text }) => text)).toEqual([
      "onboarding.setup-cannot-continue",
      "onboarding.relays-unfinished-below",
    ]);
    expect(relayPlan(withStep("inboxRelays", ["editRelays"]), "inboxRelays").lines[0]?.text).toBe(
      "onboarding.setup-cannot-continue",
    );
  });

  it("says what failed", () => {
    expect(relayFailure("operation", "defaults").title).toBe("onboarding.relays-not-saved");
    expect(relayFailure("operation", "searchDefaults").text).toBe("onboarding.setup-not-found");
    expect(relayFailure("tooLarge", "approve").text).toBe("errors.too-large-other");
    expect(relayFailure("settingsChanged", "approve").title).toBe("onboarding.relays-changed");
    expect(relayFailure("operation", null).title).toBe("onboarding.setup-not-continued");
  });
});

describe("what was found of relays", () => {
  const lines = (step: "relays" | "inboxRelays", findings: OnboardingFinding[], actions: OnboardingAction[] = []) =>
    relayFindingLines(step, findings, actions);

  it("names hosts only, as bounded plain text", () => {
    expect(relayHost("wss://Relay.Example/path?x")).toBe("relay.example");
    expect(relayHost("\u{202e}not an address")).toBe("not an address");
    expect(relayHost("\u{200b}")).toBeNull();
    expect((relayHost("x".repeat(600)) ?? "").length).toBeLessThanOrEqual(121);
  });

  it("lists what is wrong with the list, then its relays, then what to do", () => {
    const findings = [
      finding({ issue: "timedOut", endpoint: "wss://a.example", context: "declaredRoute" }),
      finding({ issue: "noUsableRoute" }),
      finding({ issue: "unreachable", endpoint: "wss://b.example", context: "declaredRoute", outcome: "success" }),
    ];
    expect(lines("relays", findings, ["useRecommendedRelays"])).toEqual([
      { text: "onboarding.list-relays-no-route" },
      { text: "onboarding.relay-timed-out", values: { relay: "a.example" } },
      { text: "onboarding.advice-relays-defaults" },
    ]);
    expect(lines("inboxRelays", findings).at(-1)).toEqual({ text: "onboarding.advice-inbox-elsewhere" });
  });

  it("introduces the relays that were searched", () => {
    expect(
      lines("inboxRelays", [finding({ issue: "unreachable", endpoint: "wss://a.example", context: "recordDiscovery" })]),
    ).toEqual([{ text: "onboarding.list-inbox-search" }, { text: "onboarding.relay-unreachable", values: { relay: "a.example" } }]);
  });

  it("tells an invalid address from a relay that refused", () => {
    const of = (context: OnboardingFinding["context"]) =>
      lines("relays", [finding({ issue: "invalidRelay", endpoint: "wss://a.example", context })])[0]?.text;
    expect(of("publishedDeclaration")).toBe("onboarding.relay-invalid");
    expect(of("unknown")).toBe("onboarding.relay-refused");
  });
});
