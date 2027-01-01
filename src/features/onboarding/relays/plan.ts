// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupRelayStepPresentation.swift,
// AccountSetupRelayStepView.swift (what it says) and AccountSetupRecoveryPresentation.swift (ChildFailure), and
// whitenoise-mac/whitenoise-mac/Features/Onboarding/AccountSetupStepPlans.swift
// How a relay step's screen words what the core offers (core/crates/domain/src/identity/onboarding/relay_plan.rs), and
// what its own last action led to. Nothing here is kept.
import type {
  OnboardingRelayRepair,
  OnboardingRepairProposal,
  OnboardingSnapshot,
  RelayAction,
  RelayExplanation,
  RelayListTitle,
  RelayPublication,
  RelayRole,
  RelayStepPlan,
  RelayTitle,
} from "../../../backend/backend";
import type { MessageKey } from "../../../i18n";
import type { SetupFailure } from "../setup/accountSetup";
import { proposalOf } from "../setup/plans";
import { failureText, type Line, stepOf } from "../setup/presentation";
import { withIds } from "./draft";
import { relayFindingLines } from "./findings";

export type { RelayAction };
export type RelayStep = "relays" | "inboxRelays";

/** What failed on a screen this one opened. A search that failed is not an action that failed. */
export interface ChildFailure {
  source: "relays" | "discovery";
  failure: SetupFailure | "discovery";
  /** It is over once the setup went on from here. */
  revision: string;
  recoveryEpoch: string | null;
}

/** What the screen knows besides the snapshot. */
export interface RelayOutcome {
  /** Of the last action, also one of another screen. */
  failure: SetupFailure | null;
  lastAction: RelayAction | null;
  child: ChildFailure | null;
}

export interface RelayEntry {
  address: string;
  /** None for inbox relays. */
  role: MessageKey | null;
  invalid: boolean;
}

export interface RelayList {
  title: MessageKey;
  entries: RelayEntry[];
}

type Status =
  | RelayStepPlan["status"]
  | "draftFailure"
  | "previewFailure"
  | "discoveryFailure"
  | "checkFailure"
  | "discardFailure"
  | "updateFailure"
  | "operationFailure";

export interface RelayPlan {
  proposal: OnboardingRepairProposal | null;
  /** The proposal's changes, when MDK tells them entry by entry. */
  repair: OnboardingRelayRepair | null;
  status: Status;
  primary: RelayAction | null;
  secondary: RelayAction[];
  /** Nothing is offered: only the sign-in can be cancelled. */
  stuck: boolean;
  /** Editing starts without withdrawing anything. */
  editsDirectly: boolean;
  /** What the title tells of is an error. */
  isProblem: boolean;
  title: MessageKey;
  lines: Line[];
  /** What pressing the primary action publishes, or that a search publishes nothing. */
  publication: MessageKey | null;
  lists: RelayList[];
  /** Building the proposal, a relay that may hold newer settings did not answer. */
  inconclusive: boolean;
  /** What these actions lose or risk is asked about first. */
  asksFirst: RelayAction[];
}

const roleText: Record<RelayRole, MessageKey> = {
  readWrite: "onboarding.relay-read-write",
  read: "onboarding.relay-read",
  write: "onboarding.relay-write",
};

const listTitle: Record<RelayListTitle, MessageKey> = {
  proposed: "onboarding.relays-proposed",
  inboxProposed: "onboarding.inbox-proposed",
  inboxWrite: "relaySetup.inbox-write-relays",
  toSearch: "onboarding.relays-to-search",
  defaults: "onboarding.relays-defaults",
};

const titleText = (title: RelayTitle): MessageKey => {
  switch (title) {
    case "inboxYours":
      return "onboarding.inbox-yours";
    case "setUp":
      return "onboarding.relays-set-up";
    case "attention":
      return "onboarding.relays-attention";
    case "notFound":
      return "onboarding.relays-not-found";
    case "review":
      return "onboarding.relays-review";
    case "manual":
      return "onboarding.relays-manual";
    case "checkAddresses":
      return "onboarding.relays-check-addresses";
    case "interrupted":
      return "onboarding.relays-interrupted";
  }
};

const explanationText = (line: RelayExplanation, inbox: boolean): MessageKey => {
  switch (line) {
    case "cannotContinue":
      return "onboarding.setup-cannot-continue";
    case "unfinishedBelow":
      return "onboarding.relays-unfinished-below";
    case "interrupted":
      return inbox ? "onboarding.inbox-interrupted-text" : "onboarding.relays-interrupted-text";
    case "invalid":
      return inbox ? "onboarding.inbox-invalid-text" : "onboarding.relays-invalid-text";
    case "manual":
      return "onboarding.relays-manual-text";
    case "inboxExplained":
      return "onboarding.inbox-explained";
    case "checkUses":
      return "onboarding.relays-check-uses";
    case "setUp":
      return "onboarding.relays-set-up-text";
    case "attention":
      return "onboarding.relays-attention-text";
    case "notFound":
      return "onboarding.relays-not-found-text";
  }
};

const publicationText = (publication: RelayPublication, inbox: boolean): MessageKey => {
  switch (publication) {
    case "searchPublishesNothing":
      return "onboarding.relays-search-explained";
    case "onlyChanges":
      return "relaySetup.only-changes";
    case "replaces":
      return inbox ? "onboarding.inbox-replaces" : "onboarding.relays-replaces";
    case "adds":
      return inbox ? "onboarding.inbox-adds" : "onboarding.relays-adds";
  }
};

/** Over once the setup went on and nothing failed since. */
export const childFailureHolds = (child: ChildFailure, snapshot: OnboardingSnapshot, failure: SetupFailure | null): boolean =>
  failure !== null ||
  (snapshot.recoveryEpoch === child.recoveryEpoch && BigInt(snapshot.revision) <= BigInt(child.revision));

const noOutcome: RelayOutcome = { failure: null, lastAction: null, child: null };

/** A step the core did not plan: nothing is offered. */
const unplanned: RelayStepPlan = {
  interrupted: false,
  invalid: false,
  canEdit: false,
  offers: { primary: null, secondary: [] },
  editFirst: { primary: null, secondary: [] },
  stuck: true,
  editsDirectly: false,
  status: "relays",
  title: "notFound",
  explanation: ["cannotContinue"],
  findings: [],
  publication: null,
  lists: [],
  inconclusive: false,
  asksFirst: [],
};

export function relayPlan(snapshot: OnboardingSnapshot, step: RelayStep, outcome: RelayOutcome = noOutcome): RelayPlan {
  const state = stepOf(snapshot, step);
  const plan = state?.relayPlan ?? unplanned;
  const inbox = step === "inboxRelays";
  const proposal = proposalOf(snapshot, step);
  const { failure, lastAction, child } = outcome;
  // After an edit that failed, or a draft of the editor that was not proposed, the editor comes first again.
  const editsFirst =
    plan.canEdit && ((failure !== null && lastAction === "edit") || (child?.source === "relays" && proposal === null));
  const { primary, secondary } = editsFirst ? plan.editFirst : plan.offers;
  const status = statusNow();
  const anyFailure = failure ?? child?.failure ?? null;

  return {
    proposal,
    repair: proposal?.relayRepair ?? null,
    status,
    primary,
    secondary,
    stuck: plan.stuck,
    editsDirectly: plan.editsDirectly,
    isProblem: anyFailure !== null || plan.interrupted || plan.invalid,
    title: titleNow(),
    lines: [...explanation(), ...relayFindingLines(step, plan.findings)],
    publication: plan.publication && publicationText(plan.publication, inbox),
    lists: plan.lists.map(({ title, entries }) => ({
      title: listTitle[title],
      entries: entries.map(({ address, role, invalid }) => ({ address, role: role && roleText[role], invalid })),
    })),
    inconclusive: plan.inconclusive,
    asksFirst: plan.asksFirst,
  };

  function statusNow(): Status {
    if (failure && lastAction === "searchDefaults") return "discoveryFailure";
    if (child) return child.source === "relays" ? "draftFailure" : "discoveryFailure";
    if (failure) {
      switch (lastAction) {
        case null:
          return "operationFailure";
        case "retry":
          return plan.interrupted ? "updateFailure" : "checkFailure";
        case "discard":
          return "discardFailure";
        case "edit":
          return "draftFailure";
        case "suggest":
        case "replaceWithDefaults":
          return "previewFailure";
        default:
          return "updateFailure";
      }
    }
    return plan.status;
  }

  function titleNow(): MessageKey {
    if (anyFailure === "settingsChanged") return "onboarding.relays-changed";
    switch (status) {
      case "operationFailure":
        return "onboarding.setup-not-continued";
      case "draftFailure":
      case "previewFailure":
        return "relaySetup.changes-not-prepared";
      case "discoveryFailure":
        return "onboarding.relays-not-found";
      case "checkFailure":
        return "onboarding.relays-not-checked";
      case "discardFailure":
        return "onboarding.relays-not-discarded";
      case "updateFailure":
        return inbox ? "relaySetup.inbox-not-updated" : "onboarding.relays-not-saved";
      default:
        return titleText(plan.title);
    }
  }

  function explanation(): Line[] {
    const one = (text: MessageKey): Line[] => [{ text }];
    if (anyFailure === "settingsChanged") return one("onboarding.relays-changed-text");
    if (failure && lastAction === "discard" && state?.actions.includes("cancelRepair")) {
      return one("onboarding.relays-not-discarded-text");
    }
    if (anyFailure) return one(failureExplanation(anyFailure));
    return plan.explanation.map((line) => ({ text: explanationText(line, inbox) }));
  }

  function failureExplanation(of: SetupFailure | "discovery"): MessageKey {
    if (of === "discovery") return "onboarding.setup-not-found";
    if (of !== "operation") return failureText[of];
    switch (status) {
      case "operationFailure":
        return failureText.operation;
      case "draftFailure":
      case "discardFailure":
        return "relaySetup.draft-kept";
      case "discoveryFailure":
        return "onboarding.setup-not-found";
      case "checkFailure":
      case "previewFailure":
        return "onboarding.relays-not-checked-text";
      default:
        return "onboarding.relays-not-saved-text";
    }
  }
}

export const asksFirst = (action: RelayAction, { asksFirst: asks }: Pick<RelayPlan, "asksFirst">): boolean =>
  asks.includes(action);

export function relayActionTitle(action: RelayAction, step: RelayStep, choosesFirst = false): MessageKey {
  const inbox = step === "inboxRelays";
  switch (action) {
    case "approve":
      return inbox ? "onboarding.use-these-relays" : "onboarding.save-relays";
    case "defaults":
      return "onboarding.use-defaults";
    case "suggest":
      return "relaySetup.suggest";
    case "searchDefaults":
      return "onboarding.search-defaults";
    case "retry":
      return "onboarding.try-again";
    case "replaceWithDefaults":
      return "relaySetup.replace-with-defaults";
    case "edit":
      if (!inbox) return "relaySetup.edit-relays";
      return choosesFirst ? "relaySetup.choose-inbox" : "relaySetup.edit-inbox";
    case "discovery":
      return inbox ? "relaySetup.look-elsewhere" : "relaySetup.find-settings";
    case "discard":
      return "onboarding.discard-changes";
  }
}

/** The list that is edited instead: what was proposed, or for a manual review the list as it is. */
export function draftOf({ proposal }: Pick<RelayPlan, "proposal">) {
  return withIds(proposal?.draft ?? []);
}

/** Whether a proposal was withdrawn and nothing else happened to the setup. */
export function isWithdrawn(before: OnboardingSnapshot, after: OnboardingSnapshot): boolean {
  return (
    after.accountIdHex === before.accountIdHex &&
    after.recoveryEpoch === before.recoveryEpoch &&
    BigInt(after.revision) > BigInt(before.revision) &&
    after.proposal === null
  );
}
