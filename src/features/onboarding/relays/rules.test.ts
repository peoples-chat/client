// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/AccountSetupRelayStepPresentationTests.swift,
// AccountSetupRelayRepairTests.swift (what the step offers for a repair), AccountSetupRecoveryPresentationTests.swift and
// (partly) AccountSetupTests.swift. A repair's rows, the draft and the addresses are the core's
// (core/crates/domain/src/identity/onboarding/relays_tests.rs, core/crates/rules/src/relays.rs).
import { describe, expect, it } from "vitest";
import type {
  OnboardingAction,
  OnboardingFinding,
  OnboardingRelayRepair,
  OnboardingRelayTag,
  OnboardingRelayTagChange,
  OnboardingRepairProposal,
  OnboardingSnapshot,
} from "../../../backend/backend";
import { fakeOnboarding, fakeOnboardingProposal, fakeOnboardingStep, fakePeople } from "../../../backend/fake";
import { accountRelays, checkRelayDraft, inboxRelays } from "../../../backend/fake/relays";
import { entriesOf } from "./draft";
import { relayFindingLines, relayHost } from "./findings";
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

function at(
  step: RelayStep,
  actions: OnboardingAction[],
  proposal: OnboardingRepairProposal | null = null,
  { status = "needsInput", findings = [], ...change }: Partial<OnboardingSnapshot> & {
    status?: "needsInput" | "retryableFailure";
    findings?: OnboardingFinding[];
  } = {},
): OnboardingSnapshot {
  const snapshot = fakeOnboarding(id, {}, { proposal, ...change });
  const steps = snapshot.steps.map((it) => (it.step === step ? fakeOnboardingStep(step, status, { actions, findings }) : it));
  return { ...snapshot, steps };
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

const canApprove = (given: OnboardingRepairProposal | null, actions: OnboardingAction[], step: RelayStep = "relays") =>
  relayPlan(at(step, actions, given), step).primary === "approve";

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

  it.each(bothSteps)("searches the defaults where nothing else is offered, and the broader search too: %s", (step) => {
    const plan = relayPlan(at(step, ["retry", "editDiscoveryRelays"]), step, outcome({ child: child("discovery") }));
    expect(plan).toMatchObject({
      primary: "searchDefaults",
      secondary: ["retry", "discovery"],
      status: "discoveryFailure",
      publication: "onboarding.relays-search-explained",
    });
    expect(plan.lists[0]?.entries.map(({ address }) => address)).toEqual(inboxRelays);
    expect(relayPlan(at(step, ["editDiscoveryRelays"]), step).secondary).toEqual(["discovery"]);
    expect(relayPlan(at(step, ["retry"]), step)).toMatchObject({ primary: "retry", secondary: [], lists: [] });
  });

  it("offers to replace an inbox list that could not be checked, after a question", () => {
    const actions: OnboardingAction[] = ["retry", "editRelays", "editDiscoveryRelays"];
    const plan = relayPlan(at("inboxRelays", actions, null, { status: "retryableFailure" }), "inboxRelays");
    expect(plan.secondary).toContain("replaceWithDefaults");
    expect(plan.primary).not.toBe("replaceWithDefaults");
    expect(asksFirst("replaceWithDefaults", plan)).toBe(true);
  });

  it.each<[RelayStep, OnboardingAction[], "needsInput" | "retryableFailure"]>([
    ["inboxRelays", ["retry", "editDiscoveryRelays"], "retryableFailure"],
    ["inboxRelays", ["retry", "editRelays", "editDiscoveryRelays"], "needsInput"],
    ["inboxRelays", ["useRecommendedRelays", "editRelays", "editDiscoveryRelays"], "retryableFailure"],
    ["relays", ["retry", "editRelays", "editDiscoveryRelays"], "retryableFailure"],
  ])("does not offer that otherwise: %s %j %s", (step, actions, status) => {
    expect(relayPlan(at(step, actions, null, { status }), step).secondary).not.toContain("replaceWithDefaults");
  });

  it.each(bothSteps)("suggests a fix first where the defaults are not offered: %s", (step) => {
    expect(relayPlan(at(step, ["retry", "editRelays"]), step)).toMatchObject({ primary: "suggest", secondary: ["retry", "edit"] });
    expect(relayPlan(at(step, ["editRelays"]), step)).toMatchObject({ primary: "suggest", secondary: ["edit"] });
    expect(relayPlan(at(step, ["retry", "editDiscoveryRelays", "editRelays"]), step)).toMatchObject({
      primary: "suggest",
      secondary: ["retry", "searchDefaults", "edit", "discovery"],
    });
    expect(relayPlan(at(step, ["useRecommendedRelays", "editRelays"]), step)).toMatchObject({
      primary: "defaults",
      secondary: ["suggest", "edit"],
    });
    expect(relayPlan(at(step, ["removeUnusableRelays", "retry"]), step).primary).toBe("suggest");
  });

  it.each(bothSteps)("suggests nothing that cannot be edited, or beside a proposal: %s", (step) => {
    const cannotEdit = relayPlan(at(step, ["retry", "useRecommendedRelays", "editDiscoveryRelays"]), step);
    expect(cannotEdit.secondary).not.toContain("suggest");
    const reviewing = relayPlan(at(step, ["approveRepair", "cancelRepair", "editRelays"], proposal(step, ["wss://a.example"])), step);
    expect([reviewing.primary, ...reviewing.secondary]).not.toContain("suggest");
    const interrupted = relayPlan(at(step, ["retry", "editRelays"], proposal(step, ["wss://a.example"])), step);
    expect(interrupted).toMatchObject({ primary: "retry", secondary: [] });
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

  it("shows a proposal before it is saved, with what each relay is for", () => {
    const given = proposal("relays", ["wss://a.example", "wss://b.example"], ["wss://b.example", "wss://c.example"], true);
    const plan = relayPlan(at("relays", ["approveRepair", "cancelRepair"], given), "relays");
    expect(plan).toMatchObject({
      primary: "approve",
      secondary: ["edit", "discard"],
      inconclusive: true,
      publication: "onboarding.relays-replaces",
      title: "onboarding.relays-review",
    });
    expect(plan.lists[0]?.entries).toEqual([
      { address: "wss://a.example", role: "onboarding.relay-read", invalid: false },
      { address: "wss://b.example", role: "onboarding.relay-read-write", invalid: false },
      { address: "wss://c.example", role: "onboarding.relay-write", invalid: false },
    ]);
    expect(asksFirst("approve", plan)).toBe(true);
    expect(asksFirst("edit", plan)).toBe(true);
    expect(asksFirst("discard", plan)).toBe(true);
    const checked = relayPlan(at("inboxRelays", ["approveRepair", "cancelRepair"], inboxProposal), "inboxRelays");
    expect(asksFirst("approve", checked)).toBe(false);
  });

  it.each([
    ["inboxRelays", proposal("inboxRelays", ["wss://inbox.example.com"], ["wss://write.example.com"]), "onboarding.relays-attention"],
    ["inboxRelays", proposal("inboxRelays", ["wss://inbox.example.com", "ws://127.0.0.1"]), "onboarding.relays-attention"],
    ["relays", proposal("relays", ["wss://read.example.com"]), "onboarding.relays-check-addresses"],
  ] as const)("has an invalid proposal corrected, not approved: %s", (step, given, title) => {
    const plan = relayPlan(at(step, ["approveRepair", "cancelRepair"], given), step);
    expect(plan).toMatchObject({ primary: "edit", secondary: ["discard"], status: "invalid", title, isProblem: true, publication: null });
    expect(plan.lists.flatMap(({ entries }) => entries).length).toBeGreaterThan(0);
  });

  it("marks the addresses that are wrong", () => {
    const plan = relayPlan(at("relays", ["cancelRepair"], proposal("relays", ["ws://a.example"], ["wss://b.example"])), "relays");
    expect(plan.lists[0]?.entries.map(({ invalid }) => invalid)).toEqual([true, false]);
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

describe("a repair of single entries", () => {
  it("is approved as a whole, and lists no relays of its own", () => {
    const read = tag(["r", "wss://read.example.com", "read"], "read");
    const other = tag(["alt", "relay list"], "other", null);
    const added = tag(["r", "wss://default.example.com", "write"], "write");
    const given = repaired("additive", [read, other], [read, other, added], [
      change("retained", read, 0, 0),
      change("retained", other, 1, 1),
      change("added", added, null, 2, { restores: "write" }),
    ]);
    expect(canApprove(given, ["approveRepair", "cancelRepair"])).toBe(true);
    expect(relayPlan(at("relays", ["approveRepair"], given), "relays")).toMatchObject({ publication: "relaySetup.only-changes", lists: [] });
  });

  it.each(["wss://127.0.0.1", "ws://relay.example.onion", "wss://relay.example.com/\u{202E}path"])(
    "is not approved with an unsafe address that stays: %s",
    (address) => {
      const plan = relayPlan(at("relays", ["approveRepair", "cancelRepair"], additive("relays", address)), "relays");
      expect(plan).toMatchObject({ status: "invalid", primary: "edit", secondary: ["discard"] });
    },
  );

  it("is approved where that is offered, for its own step", () => {
    expect(canApprove(additive(), ["cancelRepair"])).toBe(false);
    expect(canApprove(additive(), ["approveRepair"], "inboxRelays")).toBe(false);
    expect(canApprove(null, ["approveRepair"])).toBe(false);
  });

  it.each(bothSteps)("is edited only after it was withdrawn, as what it would publish: %s", (step) => {
    const plan = relayPlan(at(step, ["approveRepair", "cancelRepair"], additive(step)), step);
    expect(plan).toMatchObject({ status: "review", primary: "approve", secondary: ["edit", "discard"], editsDirectly: false });
    expect(asksFirst("edit", plan)).toBe(true);
    expect(selected(plan, step)).toMatchObject({ reads: ["wss://kept.example.com", "wss://added.example.com"] });
  });
});

describe("a manual review", () => {
  const current = tag(["r", "wss://current.example.com"], "unmarked");

  it.each<[OnboardingAction[]]>([[["editRelays", "cancelRepair"]], [["approveRepair", "editRelays", "cancelRepair"]]])(
    "is never approved: %j",
    (actions) => {
      expect(canApprove(manualReview([current]), actions)).toBe(false);
    },
  );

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

  it("offers no defaults that are there already", () => {
    const same = manualReview(accountRelays.map((address) => tag(["r", address], "unmarked")));
    expect(relayPlan(at("relays", ["editRelays", "cancelRepair"], same), "relays").secondary).toEqual(["discard"]);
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
    expect(lines("inboxRelays", findings, ["editRelays"]).at(-1)).toEqual({ text: "relaySetup.advice-inbox-edit" });
    expect(lines("relays", findings, ["editRelays"]).at(-1)).toEqual({ text: "relaySetup.advice-relays-edit" });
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
