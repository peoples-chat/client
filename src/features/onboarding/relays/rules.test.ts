// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/AccountSetupRelayStepPresentationTests.swift,
// AccountSetupRelayRepairTests.swift, AccountSetupRelayDraftTests.swift, AccountSetupRecoveryPresentationTests.swift and
// (partly) AccountSetupTests.swift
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
import { accountRelays, inboxRelays } from "../setup/defaultRelays";
import { enteredRelay, normalizedRelay, normalizedRelays } from "./address";
import { draftOfProposal, draftOfTags, draftRelay, selectionOf } from "./draft";
import { relayFindingLines, relayHost } from "./findings";
import {
  asksFirst,
  childFailureHolds,
  draftOf,
  isValidRelayProposal,
  isWithdrawn,
  type RelayOutcome,
  type RelayStep,
  relayActionTitle,
  relayPlan,
} from "./plan";
import { differsFromDefaults, editOutcome, repairOf } from "./repair";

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
): OnboardingRepairProposal & { relayRepair: OnboardingRelayRepair } {
  return {
    ...proposal(step, []),
    relayRepair: { mode, originalEventId: "event", originalContent: "", proposedContent: "", beforeTags, afterTags, changes },
  };
}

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
    expect(selectionOf(draftOf(plan), "inboxRelays")).toEqual({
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
  it("shows each change in its order, with what it makes possible", () => {
    const read = tag(["r", "wss://read.example.com", "read"], "read");
    const other = tag(["alt", "relay list"], "other", null);
    const added = tag(["r", "wss://default.example.com", "write"], "write");
    const given = repaired("additive", [read, other], [read, other, added], [
      change("retained", read, 0, 0),
      change("retained", other, 1, 1),
      change("added", added, null, 2, { restores: "write" }),
    ]);
    const rows = repairOf(given, "relays")?.rows ?? [];
    expect(rows.map((row) => row.change)).toEqual(["kept", "kept", "added"]);
    expect(rows.map(({ use }) => use)).toEqual(["read", "other", "write"]);
    expect(rows.map(({ restores }) => restores)).toEqual(["none", "none", "write"]);
    expect(rows[1]?.text).toBe("alt relay list");
    expect(rows[2]?.host).toBe("default.example.com");
    expect(canApprove(given, ["approveRepair", "cancelRepair"])).toBe(true);
    expect(relayPlan(at("relays", ["approveRepair"], given), "relays")).toMatchObject({ publication: "relaySetup.only-changes", lists: [] });
  });

  it("says why an entry goes, also one that is no address any more", () => {
    const retired = tag(["r", "ws://127.0.0.1"], "unmarked");
    const kept = tag(["r", "wss://kept.example.com"], "unmarked");
    const given = repaired("removalOnly", [retired, kept], [kept], [
      change("removed", retired, 0, null, { removalReason: "retired" }),
      change("retained", kept, 1, 0),
    ]);
    const rows = repairOf(given, "relays")?.rows;
    expect(rows?.[0]).toMatchObject({ change: "removed", removalReason: "retired", isInvalid: false });
    expect(rows?.[1]?.removalReason).toBe("none");
    expect(canApprove(given, ["approveRepair"])).toBe(true);
  });

  it.each(["wss://127.0.0.1", "ws://relay.example.onion", "wss://relay.example.com/\u{202E}path"])(
    "is not approved with an unsafe address that stays: %s",
    (address) => {
      const given = additive("relays", address);
      expect(repairOf(given, "relays")?.rows[0]?.isInvalid).toBe(true);
      const plan = relayPlan(at("relays", ["approveRepair", "cancelRepair"], given), "relays");
      expect(plan).toMatchObject({ status: "invalid", primary: "edit", secondary: ["discard"] });
    },
  );

  it("is not approved when its changes do not tell of every tag, or the content differs", () => {
    const given = additive();
    expect(canApprove(given, ["approveRepair"])).toBe(true);
    const [kept, added] = given.relayRepair.changes;
    if (!kept || !added) throw new Error("two changes");
    const unlike: Partial<OnboardingRelayRepair>[] = [
      { changes: [kept] },
      { changes: [kept, { ...added, afterIndex: 0 }] },
      { changes: [kept, { ...added, afterIndex: 7 }] },
      { changes: [kept, { ...added, afterIndex: null }] },
      { changes: [kept, { ...added, fields: ["r", "wss://other.example.com"] }] },
      { changes: [kept, { ...added, disposition: "removed" }] },
      { proposedContent: "changed" },
    ];
    for (const more of unlike) {
      expect(canApprove({ ...given, relayRepair: { ...given.relayRepair, ...more } }, ["approveRepair"]), JSON.stringify(more)).toBe(false);
    }
  });

  it("is approved where that is offered, for its own step", () => {
    expect(canApprove(additive(), ["cancelRepair"])).toBe(false);
    expect(canApprove(additive(), ["approveRepair"], "inboxRelays")).toBe(false);
    expect(canApprove(null, ["approveRepair"])).toBe(false);
    expect(repairOf(additive(), "inboxRelays")).toBeNull();
    expect(repairOf(inboxProposal, "inboxRelays")).toBeNull();
  });

  it.each(bothSteps)("is edited only after it was withdrawn, as what it would publish: %s", (step) => {
    const plan = relayPlan(at(step, ["approveRepair", "cancelRepair"], additive(step)), step);
    expect(plan).toMatchObject({ status: "review", primary: "approve", secondary: ["edit", "discard"], editsDirectly: false });
    expect(asksFirst("edit", plan)).toBe(true);
    expect(selectionOf(draftOf(plan), step)).toMatchObject({ reads: ["wss://kept.example.com", "wss://added.example.com"] });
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
    expect(selectionOf(draftOf(plan), step)).toMatchObject({ reads: ["wss://current.example.com"] });
  });

  it("is edited as the list is, with what is wrong with it", () => {
    const given = repaired(
      "manualReview",
      [
        tag(["r", "wss://both.example.com"], "unmarked"),
        tag(["r", "wss://read.example.com", "READ"], "read"),
        tag(["r", "WSS://Read.Example.com", "Write", "extra"], "write"),
        tag(["r", "ws://onion.example.onion"], "unmarked"),
        tag(["r", "wss://unknown.example.com", "maybe"], "other"),
        tag(["alt", "relay list"], "other", null),
      ],
      [],
      [],
    );
    const draft = repairOf(given, "relays")?.draft ?? [];
    expect(draft.map(({ address }) => address)).toEqual(["wss://both.example.com", "wss://read.example.com", "ws://onion.example.onion"]);
    expect(draft.every(({ reads, writes }) => reads && writes)).toBe(true);
    expect(selectionOf(draft, "relays")).toEqual({ type: "invalidAddress", id: draft[2]?.id });
  });

  it("offers the defaults only where they differ, also in their uses", () => {
    const defaults = ["wss://one.example.com", "wss://two.example.com"];
    const one = tag(["r", "WSS://ONE.example.com"], "unmarked");
    const two = tag(["r", "wss://two.example.com"], "unmarked");
    const differs = (tags: OnboardingRelayTag[], step: RelayStep = "relays") =>
      differsFromDefaults(manualReview(tags, step).relayRepair, defaults, step);
    expect(differs([one, two])).toBe(false);
    expect(differs([one])).toBe(true);
    expect(differs([one, tag(["r", "wss://two.example.com", "write"], "write")])).toBe(true);
    expect(differs([one, two], "inboxRelays")).toBe(false);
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

describe("a draft", () => {
  const relay = (address: string, reads = true, writes = true) => draftRelay({ address, reads, writes });
  const numbered = (count: number, writes = true) =>
    Array.from({ length: count }, (_, index) => relay(`wss://relay${index}.example.com`, true, writes));

  it("keeps what each relay is for", () => {
    const draft = draftOfProposal(
      proposal("relays", ["wss://read.example.com", "wss://both.example.com"], ["wss://both.example.com", "wss://write.example.com"]),
    );
    expect(draft).toHaveLength(3);
    expect(selectionOf(draft, "relays")).toEqual({
      reads: ["wss://read.example.com", "wss://both.example.com"],
      writes: ["wss://both.example.com", "wss://write.example.com"],
    });
  });

  it("keeps an invalid address to correct, which stops the whole list", () => {
    const draft = draftOfProposal(proposal("relays", ["ws://127.0.0.1"], ["wss://write.example.com"]));
    expect(draft[0]?.address).toBe("ws://127.0.0.1");
    expect(selectionOf(draft, "relays")).toEqual({ type: "invalidAddress", id: draft[0]?.id });
    const corrected = draft.map((it, index) => (index === 0 ? { ...it, address: " wss://read.example.com " } : it));
    expect(selectionOf(corrected, "relays")).toEqual({ reads: ["wss://read.example.com"], writes: ["wss://write.example.com"] });
  });

  it("joins the uses of an address that is there twice", () => {
    const draft = [relay("WSS://RELAY.EXAMPLE.COM", true, false), relay("wss://relay.example.com", false, true)];
    expect(selectionOf(draft, "relays")).toEqual({ reads: ["wss://relay.example.com"], writes: ["wss://relay.example.com"] });
  });

  it("needs a write relay, and a use for each", () => {
    expect(selectionOf([relay("wss://read.example.com", true, false)], "relays")).toEqual({ type: "missingWriteRelay" });
    const unused = relay("wss://other.example.com", false, false);
    expect(selectionOf([relay("wss://write.example.com"), unused], "relays")).toEqual({ type: "missingRole", id: unused.id });
    expect(selectionOf([], "relays")).toEqual({ type: "missingWriteRelay" });
  });

  it("of inbox relays has no uses, and is not empty", () => {
    const draft = [relay("WSS://INBOX.EXAMPLE.COM", true, false), relay("wss://inbox.example.com", true, false), relay("wss://other.example.com")];
    expect(selectionOf(draft, "inboxRelays")).toEqual({ reads: ["wss://inbox.example.com", "wss://other.example.com"], writes: [] });
    expect(selectionOf([], "inboxRelays")).toEqual({ type: "missingInboxRelay" });
  });

  it("takes sixteen addresses, each counted once", () => {
    expect(selectionOf(numbered(16), "relays")).toMatchObject({ reads: { length: 16 }, writes: { length: 16 } });
    expect(selectionOf([...numbered(16), relay("wss://relay0.example.com")], "relays")).toMatchObject({ reads: { length: 16 } });
    expect(selectionOf([...numbered(16), relay("wss://overflow.example.com", true, false)], "relays")).toEqual({ type: "tooManyRelays" });
    expect(selectionOf(numbered(16, false), "inboxRelays")).toMatchObject({ reads: { length: 16 } });
    expect(selectionOf(numbered(17, false), "inboxRelays")).toEqual({ type: "tooManyRelays" });
  });

  it.each([
    "wss://one.example.com\nwss://two.example.com",
    "wss://one.example.com/path wss://two.example.com",
    "wss://127.0.0.1",
    "wss://[::1]",
    "wss://user:password@relay.example.com",
    "wss://relay.example.com/\u{202E}path",
    `wss://${"a".repeat(2048)}`,
  ])("is stopped by what is not one public address", (address) => {
    const wrong = relay(address);
    expect(selectionOf([relay("wss://valid.example.com"), wrong], "relays")).toEqual({ type: "invalidAddress", id: wrong.id });
  });

  it("leaves out tags that name no relay", () => {
    expect(draftOfTags([tag(["r", " "], "unmarked"), tag(["r"], "unmarked", null), tag(["x", "wss://a.example"], "other")])).toEqual([]);
  });
});

describe("an address", () => {
  it("is compared without its case, its fragment and the space around it", () => {
    expect(enteredRelay("  WSS://Relay.Example.COM \n")).toBe("wss://relay.example.com");
    expect(normalizedRelay("wss://relay.example.com#part")).toBe("wss://relay.example.com");
    expect(normalizedRelay("wss://relay.example.com/Path?Q=1")).toBe("wss://relay.example.com/Path?Q=1");
    expect(normalizedRelay("wss://relay.example.com:7777/")).toBe("wss://relay.example.com:7777/");
    expect(normalizedRelay("wss://relay.example.com?q")).toBe("wss://relay.example.com?q");
    expect(enteredRelay("relay.example.com")).toBeNull();
    expect(enteredRelay("")).toBeNull();
  });

  it("is listed once, among sixteen at most", () => {
    expect(normalizedRelays(["wss://a.example", "WSS://A.example"])).toEqual(["wss://a.example"]);
    expect(normalizedRelays(["wss://a.example", "ws://b.example"])).toBeNull();
    expect(normalizedRelays(Array<string>(17).fill("wss://a.example"))).toBeNull();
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
