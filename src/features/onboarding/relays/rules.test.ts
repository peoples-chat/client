// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/AccountSetupRelayStepPresentationTests.swift,
// AccountSetupRelayRepairTests.swift (what the step offers for a repair), AccountSetupRecoveryPresentationTests.swift and
// (partly) AccountSetupTests.swift. What a relay step offers, a repair's rows, the draft and the addresses are the core's
// (core/crates/domain/src/identity/onboarding/relay_plan_tests.rs and relays_tests.rs, core/crates/rules/src/relays.rs);
// here its words, and what the screen's own last action leads to.
import { describe, expect, it } from "vitest";
import type {
  OnboardingAction,
  OnboardingRelayRepair,
  OnboardingRelayTag,
  OnboardingRelayTagChange,
  OnboardingRepairProposal,
  OnboardingSnapshot,
} from "../../../backend/backend";
import { fakeOnboarding, fakeOnboardingProposal, fakeOnboardingStep, fakePeople } from "../../../backend/fake";
import { accountRelays, checkRelayDraft, inboxRelays } from "../../../backend/fake/relays";
import { entriesOf } from "./draft";
import { relayFindingLines } from "./findings";
import {
  asksFirst,
  childFailureHolds,
  draftOf,
  isWithdrawn,
  type RelayOutcome,
  type RelayStep,
  relayActionTitle,
  relayPlan,
} from "./plan";
import { editOutcome } from "./repair";

const id = fakePeople[0]?.accountIdHex ?? "";
const bothSteps: RelayStep[] = ["relays", "inboxRelays"];

function at(
  step: RelayStep,
  actions: OnboardingAction[],
  proposal: OnboardingRepairProposal | null = null,
  { status = "needsInput", ...change }: Partial<OnboardingSnapshot> & { status?: "needsInput" | "retryableFailure" } = {},
): OnboardingSnapshot {
  const snapshot = fakeOnboarding(id, {}, { proposal, ...change });
  const steps = snapshot.steps.map((it) => (it.step === step ? fakeOnboardingStep(step, status, { actions }) : it));
  // Through the fake again, which plans the relay steps as the core does.
  return fakeOnboarding(id, {}, { ...snapshot, steps });
}

const outcome = (change: Partial<RelayOutcome>): RelayOutcome => ({ failure: null, lastAction: null, child: null, ...change });
const child = (source: "relays" | "discovery") =>
  ({ source, failure: source === "relays" ? "operation" : "discovery", revision: "1", recoveryEpoch: null }) as const;

const proposal = (step: RelayStep, readRelays: string[], writeRelays: string[] = [], inconclusive = false) =>
  fakeOnboardingProposal(step, "1", { readRelays, writeRelays, inconclusive });
const inboxProposal = proposal("inboxRelays", ["wss://inbox.example.com"]);

function tag(fields: string[], role: OnboardingRelayTag["role"], endpoint: string | null = fields[1] ?? null): OnboardingRelayTag {
  return { fields, role, endpoint };
}

const change = (
  disposition: OnboardingRelayTagChange["disposition"],
  of: OnboardingRelayTag,
  beforeIndex: number | null,
  afterIndex: number | null,
  more: Partial<OnboardingRelayTagChange> = {},
): OnboardingRelayTagChange => ({
  disposition,
  beforeIndex,
  afterIndex,
  fields: of.fields,
  endpoint: of.endpoint ?? null,
  role: of.role,
  restores: "none",
  removalReason: "none",
  ...more,
});

function repaired(
  mode: OnboardingRelayRepair["mode"],
  beforeTags: OnboardingRelayTag[],
  afterTags: OnboardingRelayTag[],
  changes: OnboardingRelayTagChange[],
  step: RelayStep = "relays",
): OnboardingRepairProposal {
  return fakeOnboardingProposal(step, "1", {
    relayRepair: { mode, originalEventId: "event", originalContent: "", proposedContent: "", beforeTags, afterTags, changes },
  });
}

/** What the plan's draft would propose. */
const selected = (plan: Parameters<typeof draftOf>[0], step: RelayStep) => checkRelayDraft(entriesOf(draftOf(plan)), step);

function manualReview(tags: OnboardingRelayTag[], step: RelayStep = "relays") {
  return repaired("manualReview", tags, tags, tags.map((it, index) => change("retained", it, index, index)), step);
}

/** One entry is kept and one is added. */
function additive(step: RelayStep = "relays", keptAddress = "wss://kept.example.com") {
  const inbox = step === "inboxRelays";
  const name = inbox ? "relay" : "r";
  const role = inbox ? "inbox" : "unmarked";
  const kept = tag([name, keptAddress], role);
  const added = tag([name, "wss://added.example.com"], role);
  const changes = [
    change("retained", kept, 0, 0),
    change("added", added, null, 1, { restores: inbox ? "inbox" : "readAndWrite" }),
  ];
  return repaired("additive", [kept], [kept, added], changes, step);
}

describe("a relay step", () => {
  it("offers the defaults, and says what they add before it adds them", () => {
    const actions: OnboardingAction[] = ["useRecommendedRelays", "retry", "editRelays", "editDiscoveryRelays"];
    const plan = relayPlan(at("relays", actions), "relays");
    expect(plan).toMatchObject({
      primary: "defaults",
      secondary: ["suggest", "edit", "discovery"],
      title: "onboarding.relays-set-up",
      publication: "onboarding.relays-adds",
    });
    expect(plan.lists[0]?.entries.map(({ address }) => address)).toEqual(accountRelays);
    expect(plan.lists[0]?.entries[0]?.role).toBe("onboarding.relay-read-write");
    const inbox = relayPlan(at("inboxRelays", ["useRecommendedRelays"]), "inboxRelays");
    expect(inbox).toMatchObject({ primary: "defaults", publication: "onboarding.inbox-adds", title: "onboarding.inbox-yours" });
    expect(inbox.lists[0]?.entries).toEqual(inboxRelays.map((address) => ({ address, role: null, invalid: false })));
  });

  it("keeps the defaults on offer after a search failed", () => {
    const snapshot = at("inboxRelays", ["useRecommendedRelays", "editRelays", "editDiscoveryRelays"]);
    const plan = relayPlan(snapshot, "inboxRelays", outcome({ failure: "operation", child: child("discovery") }));
    expect(plan).toMatchObject({ primary: "defaults", status: "discoveryFailure", title: "onboarding.relays-not-found" });
    expect(plan.secondary).toEqual(["suggest", "edit", "discovery"]);
    expect(plan.lines[0]?.text).toBe("onboarding.setup-not-found");
  });

  it("asks for a suggestion again when it failed", () => {
    const plan = relayPlan(at("relays", ["retry", "editRelays"]), "relays", outcome({ failure: "operation", lastAction: "suggest" }));
    expect(plan).toMatchObject({ primary: "suggest", status: "previewFailure", title: "relaySetup.changes-not-prepared" });
    expect(plan.lines[0]?.text).toBe("onboarding.relays-not-checked-text");
  });

  it("leads to the editor when what was entered there was not proposed", () => {
    const plan = relayPlan(at("relays", ["editRelays"]), "relays", outcome({ failure: "operation", child: child("relays") }));
    expect(plan).toMatchObject({ primary: "edit", status: "draftFailure" });
    expect(plan.lines[0]?.text).toBe("relaySetup.draft-kept");
  });

  it.each(bothSteps)("only finishes a publication that was begun, and else can be left: %s", (step) => {
    const begun = proposal(step, ["wss://a.example"]);
    const retryable = relayPlan(at(step, ["retry", "cancelOnboarding", "editDiscoveryRelays"], begun), step, outcome({ child: child("discovery") }));
    expect(retryable).toMatchObject({ primary: "retry", secondary: [], stuck: false, isProblem: true });
    expect(relayPlan(at(step, ["retry"], begun), step).title).toBe("onboarding.relays-interrupted");
    const stranded = relayPlan(at(step, ["cancelOnboarding"], begun), step);
    expect(stranded).toMatchObject({ primary: null, secondary: [], stuck: true, status: "interrupted" });
    expect(stranded.lines.map(({ text }) => text)).toEqual([
      "onboarding.setup-cannot-continue",
      "onboarding.relays-unfinished-below",
    ]);
    // Any action is a way on.
    expect(relayPlan(at(step, ["editDiscoveryRelays"]), step).stuck).toBe(false);
    expect(relayPlan(at(step, []), step).stuck).toBe(true);
  });

  it("does again what failed, rather than starting over", () => {
    const reviewing = at("inboxRelays", ["approveRepair", "cancelRepair"], inboxProposal);
    const of = (change: Partial<RelayOutcome>) => relayPlan(reviewing, "inboxRelays", outcome({ failure: "operation", ...change }));
    expect(of({ lastAction: "edit" })).toMatchObject({ primary: "edit", status: "draftFailure" });
    expect(of({ lastAction: "approve" })).toMatchObject({ primary: "approve", status: "updateFailure", title: "relaySetup.inbox-not-updated" });
    expect(of({ lastAction: "discard" })).toMatchObject({ status: "discardFailure", lines: [{ text: "onboarding.relays-not-discarded-text" }] });
    // Nobody knows what failed.
    expect(of({})).toMatchObject({ primary: "approve", status: "operationFailure", title: "onboarding.setup-not-continued" });
    const lookup = relayPlan(at("relays", ["retry"]), "relays", outcome({ failure: "operation", lastAction: "retry" }));
    expect(lookup).toMatchObject({ primary: "retry", status: "checkFailure" });
  });

  it("says what failed in its own words, and that settings changed", () => {
    const of = (failure: RelayOutcome["failure"]) =>
      relayPlan(at("relays", ["useRecommendedRelays"]), "relays", outcome({ failure, lastAction: "defaults" }));
    expect(of("operation")).toMatchObject({ title: "onboarding.relays-not-saved", lines: [{ text: "onboarding.relays-not-saved-text" }] });
    expect(of("tooLarge").lines[0]?.text).toBe("errors.too-large-other");
    expect(of("settingsChanged")).toMatchObject({ title: "onboarding.relays-changed", lines: [{ text: "onboarding.relays-changed-text" }] });
  });

  it("forgets what failed on another screen once the setup went on", () => {
    const failed = child("relays");
    const snapshot = (revision: string, recoveryEpoch: string | null = null) => fakeOnboarding(id, {}, { revision, recoveryEpoch });
    expect(childFailureHolds(failed, snapshot("1"), null)).toBe(true);
    expect(childFailureHolds(failed, snapshot("2"), null)).toBe(false);
    expect(childFailureHolds(failed, snapshot("2"), "operation")).toBe(true);
    expect(childFailureHolds(failed, snapshot("1", "next"), null)).toBe(false);
  });

  it("names its actions for the step", () => {
    expect(relayActionTitle("edit", "relays")).toBe("relaySetup.edit-relays");
    expect(relayActionTitle("edit", "inboxRelays")).toBe("relaySetup.edit-inbox");
    expect(relayActionTitle("edit", "inboxRelays", true)).toBe("relaySetup.choose-inbox");
    expect(relayActionTitle("discovery", "relays")).toBe("relaySetup.find-settings");
    expect(relayActionTitle("discovery", "inboxRelays")).toBe("relaySetup.look-elsewhere");
  });
});

describe("editing a proposal", () => {
  it("keeps its addresses, without write roles for an inbox", () => {
    const given = proposal("inboxRelays", ["wss://inbox.example.com"], ["wss://write.example.com"]);
    const plan = relayPlan(at("inboxRelays", ["cancelRepair"], given), "inboxRelays");
    expect(selected(plan, "inboxRelays")).toEqual({
      type: "selection",
      reads: ["wss://inbox.example.com", "wss://write.example.com"],
      writes: [],
    });
  });

  it("is done when it was withdrawn, and not by anything else", () => {
    const before = at("inboxRelays", ["cancelRepair"], inboxProposal);
    const after = (more: Partial<OnboardingSnapshot>) => ({ ...before, revision: "2", proposal: null, ...more });
    expect(isWithdrawn(before, after({}))).toBe(true);
    expect(isWithdrawn(before, after({ revision: "1" }))).toBe(false);
    expect(isWithdrawn(before, after({ proposal: inboxProposal }))).toBe(false);
    expect(isWithdrawn(before, after({ accountIdHex: "different" }))).toBe(false);
    expect(isWithdrawn(before, after({ recoveryEpoch: "different" }))).toBe(false);
  });
});

describe("a manual review", () => {
  const current = tag(["r", "wss://current.example.com"], "unmarked");

  it.each(bothSteps)("is edited at once, or replaced with the defaults: %s", (step) => {
    const role = step === "relays" ? "unmarked" : "inbox";
    const given = manualReview([tag([step === "relays" ? "r" : "relay", "wss://current.example.com"], role)], step);
    const plan = relayPlan(at(step, ["editRelays", "cancelRepair"], given), step);
    expect(plan).toMatchObject({
      status: "manualReview",
      primary: "edit",
      secondary: ["replaceWithDefaults", "discard"],
      editsDirectly: true,
      isProblem: false,
      publication: null,
    });
    for (const action of ["edit", "discard", "replaceWithDefaults"] as const) expect(asksFirst(action, plan)).toBe(false);
    expect(selected(plan, step)).toMatchObject({ reads: ["wss://current.example.com"] });
  });

  it("is what an edit without a change leads to", () => {
    const unchanged = at("relays", ["editRelays", "cancelRepair"], manualReview([current]));
    expect(editOutcome(unchanged, "relays", false)).toBe("unchanged");
    expect(editOutcome(unchanged, "relays", true)).toBe("failed");
    expect(editOutcome(unchanged, "inboxRelays", false)).toBe("failed");
    expect(editOutcome(at("relays", ["approveRepair", "cancelRepair"], additive()), "relays", false)).toBe("review");
    expect(editOutcome(at("relays", ["cancelRepair"], additive()), "relays", false)).toBe("failed");
  });
});

describe("what was found of relays", () => {
  it("is worded for the step: the list, a relay by its host, and what to do", () => {
    const lines = relayFindingLines("inboxRelays", [
      { type: "list", issue: "noRoute" },
      { type: "relay", issue: "timedOut", relay: "a.example" },
      { type: "issue", issue: "rateLimited", address: "b.example" },
      { type: "advice", advice: "edit" },
    ]);
    expect(lines).toEqual([
      { text: "onboarding.list-inbox-no-route" },
      { text: "onboarding.relay-timed-out", values: { relay: "a.example" } },
      { text: "onboarding.issue-rate-limited", address: "b.example" },
      { text: "relaySetup.advice-inbox-edit" },
    ]);
    expect(relayFindingLines("relays", [{ type: "advice", advice: "defaults" }])).toEqual([
      { text: "onboarding.advice-relays-defaults" },
    ]);
  });
});
