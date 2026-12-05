// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupRelayStepPresentation.swift,
// AccountSetupRelayStepView.swift (what it says) and AccountSetupRecoveryPresentation.swift (ChildFailure), and
// whitenoise-mac/whitenoise-mac/Features/Onboarding/AccountSetupStepPlans.swift
// What a relay step's screen offers and says for a snapshot. Nothing here is kept.
import type { OnboardingAction, OnboardingRepairProposal, OnboardingSnapshot } from "../../../backend/backend";
import type { MessageKey } from "../../../i18n";
import type { SetupFailure } from "../setup/accountSetup";
import { accountRelays, inboxRelays } from "../setup/defaultRelays";
import { isBegun, proposalOf } from "../setup/plans";
import { failureText, type Line, stepOf } from "../setup/presentation";
import { normalizedRelay, normalizedRelays, shownAddress } from "./address";
import { draftOfProposal, isProblem, selectionOf } from "./draft";
import { relayFindingLines } from "./findings";
import { differsFromDefaults, type Repair, repairOf } from "./repair";

export type RelayStep = "relays" | "inboxRelays";
export type RelayAction =
  | "approve"
  | "defaults"
  | "suggest"
  | "searchDefaults"
  | "retry"
  | "replaceWithDefaults"
  | "edit"
  | "discovery"
  | "discard";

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
  | "relays"
  | "review"
  | "manualReview"
  | "invalid"
  | "interrupted"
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
  repair: Repair | null;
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
}

export const defaultsOf = (step: RelayStep): readonly string[] => (step === "inboxRelays" ? inboxRelays : accountRelays);

function roleText(reads: boolean, writes: boolean): MessageKey {
  if (reads && writes) return "onboarding.relay-read-write";
  return writes ? "onboarding.relay-write" : "onboarding.relay-read";
}

/** Whether the whole list can be shown for what it is. One address that cannot hides nothing: it stops the rest. */
export function isValidRelayProposal(proposal: OnboardingRepairProposal): boolean {
  const { step, readRelays, writeRelays } = proposal;
  if (step !== "relays" && step !== "inboxRelays") return false;
  if (!normalizedRelays(readRelays) || !normalizedRelays(writeRelays)) return false;
  if (step === "inboxRelays" && writeRelays.length > 0) return false;
  // What is published is the changes, so each published tag has to be in order.
  if (proposal.relayRepair) return repairOf(proposal, step)?.isApprovable ?? false;
  return !isProblem(selectionOf(draftOfProposal(proposal), step));
}

const listed = (addresses: readonly string[], role: (address: string) => MessageKey | null): RelayEntry[] =>
  [...new Set(addresses)].map((address) => ({
    address: shownAddress(address) ?? "",
    role: role(address),
    invalid: normalizedRelay(address) === null,
  }));

function proposedLists({ readRelays, writeRelays }: OnboardingRepairProposal, step: RelayStep): RelayList[] {
  if (step === "relays") {
    const role = (address: string) => roleText(readRelays.includes(address), writeRelays.includes(address));
    return [{ title: "onboarding.relays-proposed", entries: listed([...readRelays, ...writeRelays], role) }];
  }
  return [
    { title: "onboarding.inbox-proposed", entries: listed(readRelays, () => null) },
    { title: "relaySetup.inbox-write-relays", entries: listed(writeRelays, () => null) },
  ];
}

/** Over once the setup went on and nothing failed since. */
export const childFailureHolds = (child: ChildFailure, snapshot: OnboardingSnapshot, failure: SetupFailure | null): boolean =>
  failure !== null ||
  (snapshot.recoveryEpoch === child.recoveryEpoch && BigInt(snapshot.revision) <= BigInt(child.revision));

const noOutcome: RelayOutcome = { failure: null, lastAction: null, child: null };

export function relayPlan(snapshot: OnboardingSnapshot, step: RelayStep, outcome: RelayOutcome = noOutcome): RelayPlan {
  const state = stepOf(snapshot, step);
  const actions = state?.actions ?? [];
  const allows = (action: OnboardingAction) => actions.includes(action);
  const inbox = step === "inboxRelays";
  const proposal = proposalOf(snapshot, step);
  const repair = repairOf(proposal, step);
  const { failure, lastAction, child } = outcome;

  const manual = repair?.isManualReview ?? false;
  const interrupted = !manual && isBegun(proposal, actions);
  const invalid = proposal !== null && !manual && !isValidRelayProposal(proposal);
  const editsCurrent = proposal === null || manual;
  // What can be withdrawn can be edited after it.
  const canEdit =
    !interrupted && ((editsCurrent && allows("editRelays")) || (proposal !== null && allows("cancelRepair")));
  const canDiscover = !interrupted && allows("editDiscoveryRelays");
  const canSearchDefaults = proposal === null && canDiscover && !allows("useRecommendedRelays");
  // It only ever runs on a press. `removeUnusableRelays`: it would remove a relay that cannot serve its role.
  const canSuggest = proposal === null && !interrupted && (allows("editRelays") || allows("removeUnusableRelays"));
  const lookupFailed = state?.status === "retryableFailure";
  const canReplace =
    allows("editRelays") &&
    (manual && proposal?.relayRepair
      ? differsFromDefaults(proposal.relayRepair, defaultsOf(step), step)
      : inbox && lookupFailed && proposal === null && !allows("useRecommendedRelays"));

  const primary = primaryAction();
  const secondary: RelayAction[] = [];
  // Searching the defaults leaves the public indexers out; until then the broader search stays on offer.
  if ((primary === "searchDefaults" || primary === "suggest") && allows("retry")) secondary.push("retry");
  if (primary === "suggest" && canSearchDefaults) secondary.push("searchDefaults");
  if (canSuggest && primary !== "suggest") secondary.push("suggest");
  if (canReplace) secondary.push("replaceWithDefaults");
  if (canEdit && primary !== "edit") secondary.push("edit");
  if (canDiscover) secondary.push("discovery");
  if (proposal !== null && allows("cancelRepair")) secondary.push("discard");
  const stuck = primary === null && secondary.length === 0;
  const status = statusNow();
  const anyFailure = failure ?? child?.failure ?? null;

  return {
    proposal,
    repair,
    status,
    primary,
    secondary,
    stuck,
    editsDirectly: editsCurrent && allows("editRelays"),
    isProblem: anyFailure !== null || interrupted || invalid,
    title: titleNow(),
    lines: linesNow(),
    publication: publicationNow(),
    lists: listsNow(),
    inconclusive: proposal?.inconclusive ?? false,
  };

  function primaryAction(): RelayAction | null {
    if (interrupted) return allows("retry") ? "retry" : null;
    if (failure && lastAction === "edit" && canEdit) return "edit";
    // There is nothing to approve: the list as it is gets edited.
    if (manual) return canEdit ? "edit" : null;
    if (invalid && canEdit) return "edit";
    if (child?.source === "relays" && proposal === null && canEdit) return "edit";
    if (proposal !== null && allows("approveRepair") && !invalid) return "approve";
    if (allows("useRecommendedRelays")) return "defaults";
    // A small fix that is ready is easier than an empty editor or the same check again.
    if (canSuggest) return "suggest";
    if (canSearchDefaults) return "searchDefaults";
    if (allows("retry")) return "retry";
    return canEdit ? "edit" : null;
  }

  function statusNow(): Status {
    if (failure && lastAction === "searchDefaults") return "discoveryFailure";
    if (child) return child.source === "relays" ? "draftFailure" : "discoveryFailure";
    if (failure) {
      switch (lastAction) {
        case null:
          return "operationFailure";
        case "retry":
          return interrupted ? "updateFailure" : "checkFailure";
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
    if (interrupted) return "interrupted";
    if (manual) return "manualReview";
    if (invalid) return "invalid";
    return proposal ? "review" : "relays";
  }

  function titleNow(): MessageKey {
    if (anyFailure === "settingsChanged") return "onboarding.relays-changed";
    switch (status) {
      case "operationFailure":
        return "onboarding.setup-not-continued";
      case "relays":
        if (inbox) return "onboarding.inbox-yours";
        if (allows("useRecommendedRelays")) return "onboarding.relays-set-up";
        return allows("editRelays") ? "onboarding.relays-attention" : "onboarding.relays-not-found";
      case "review":
        return "onboarding.relays-review";
      case "manualReview":
        return "onboarding.relays-manual";
      case "invalid":
        return inbox ? "onboarding.relays-attention" : "onboarding.relays-check-addresses";
      case "interrupted":
        return "onboarding.relays-interrupted";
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
    }
  }

  function linesNow(): Line[] {
    return [...explanation(), ...relayFindingLines(step, state?.findings ?? [], actions)];
  }

  function explanation(): Line[] {
    const one = (text: MessageKey): Line[] => [{ text }];
    if (anyFailure === "settingsChanged") return one("onboarding.relays-changed-text");
    if (failure && lastAction === "discard" && allows("cancelRepair")) return one("onboarding.relays-not-discarded-text");
    if (anyFailure) return one(failureExplanation(anyFailure));
    if (stuck) {
      const unfinished = proposal ? one("onboarding.relays-unfinished-below") : [];
      return [{ text: "onboarding.setup-cannot-continue" }, ...unfinished];
    }
    if (interrupted) return one(inbox ? "onboarding.inbox-interrupted-text" : "onboarding.relays-interrupted-text");
    if (invalid) return one(inbox ? "onboarding.inbox-invalid-text" : "onboarding.relays-invalid-text");
    if (manual) return one("onboarding.relays-manual-text");
    if (inbox) return one("onboarding.inbox-explained");
    if (proposal) return one("onboarding.relays-check-uses");
    if (allows("useRecommendedRelays")) return one("onboarding.relays-set-up-text");
    return one(allows("editRelays") ? "onboarding.relays-attention-text" : "onboarding.relays-not-found-text");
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

  function publicationNow(): MessageKey | null {
    if (canSearchDefaults) return "onboarding.relays-search-explained";
    if (invalid || manual || stuck) return null;
    if (repair) return "relaySetup.only-changes";
    if (proposal) return inbox ? "onboarding.inbox-replaces" : "onboarding.relays-replaces";
    if (!allows("useRecommendedRelays")) return null;
    return inbox ? "onboarding.inbox-adds" : "onboarding.relays-adds";
  }

  function listsNow(): RelayList[] {
    if (repair) return [];
    if (proposal) return proposedLists(proposal, step).filter(({ entries }) => entries.length > 0);
    if (canSearchDefaults) return [{ title: "onboarding.relays-to-search", entries: listed(inboxRelays, () => null) }];
    if (!allows("useRecommendedRelays")) return [];
    const role = () => (inbox ? null : roleText(true, true));
    return [{ title: "onboarding.relays-defaults", entries: listed(defaultsOf(step), role) }];
  }
}

/** What an action loses or risks is asked about first. A manual review has no change to lose. */
export function asksFirst(action: RelayAction, { repair, proposal, inconclusive }: RelayPlan): boolean {
  if (action === "approve") return inconclusive;
  if (repair?.isManualReview) return false;
  return action === "discard" || action === "replaceWithDefaults" || (action === "edit" && proposal !== null);
}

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
export function draftOf({ proposal, repair }: Pick<RelayPlan, "proposal" | "repair">) {
  return repair?.draft ?? (proposal ? draftOfProposal(proposal) : []);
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
