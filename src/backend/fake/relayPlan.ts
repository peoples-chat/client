// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupRelayStepPresentation.swift,
// AccountSetupRelayFindingPresentation.swift and
// whitenoise-mac/whitenoise-mac/Features/Onboarding/AccountSetupStepPlans.swift
// The fake's copy of what a relay step's screen offers and says
// (core/crates/domain/src/identity/onboarding/relay_plan.rs).
import type {
  DefaultRelays,
  ListIssue,
  OnboardingAction,
  OnboardingFinding,
  OnboardingRepairProposal,
  OnboardingStepState,
  RelayAction,
  RelayExplanation,
  RelayFindingLine,
  RelayIssue,
  RelayOffers,
  RelayRole,
  RelayStepList,
  RelayStepPlan,
  RelayStepStatus,
  RelayTitle,
  ShownRelay,
} from "../backend";
import { plainLine } from "../../features/onboarding/setup/presentation";

/** The relay's host as text: what a relay list says about itself is not to be trusted. */
export function relayHost(endpoint: string): string | null {
  const bounded = [...endpoint].slice(0, 512).join("").trim();
  const host = URL.canParse(bounded) ? new URL(bounded).hostname : "";
  return plainLine(host || bounded, 120);
}

const roleOf = (reads: boolean, writes: boolean): RelayRole =>
  reads && writes ? "readWrite" : writes ? "write" : "read";

const entry = ({ shown, invalid }: ShownRelay, role: RelayRole | null) => ({ address: shown ?? "", role, invalid });

function proposedLists({ relays }: OnboardingRepairProposal, inbox: boolean): RelayStepList[] {
  const lists: RelayStepList[] = inbox
    ? [
        { title: "inboxProposed", entries: relays.filter((it) => it.reads).map((it) => entry(it.relay, null)) },
        { title: "inboxWrite", entries: relays.filter((it) => it.writes).map((it) => entry(it.relay, null)) },
      ]
    : [{ title: "proposed", entries: relays.map((it) => entry(it.relay, roleOf(it.reads, it.writes))) }];
  return lists.filter(({ entries }) => entries.length > 0);
}

type Step = Pick<OnboardingStepState, "step" | "status" | "actions" | "findings">;

export function relayPlan(
  state: Step,
  anyProposal: OnboardingRepairProposal | null,
  defaults: DefaultRelays,
): RelayStepPlan {
  const { step, actions } = state;
  const allows = (action: OnboardingAction) => actions.includes(action);
  const inbox = step === "inboxRelays";
  const proposal = anyProposal?.step === step ? anyProposal : null;
  const repair = proposal?.relayRepair ?? null;

  const manual = repair?.mode === "manualReview";
  const begun = proposal !== null && !allows("approveRepair") && !allows("cancelRepair");
  const interrupted = !manual && begun;
  const invalid = proposal !== null && !manual && !proposal.valid;
  const editsCurrent = proposal === null || manual;
  const canEdit = !interrupted && ((editsCurrent && allows("editRelays")) || (proposal !== null && allows("cancelRepair")));
  const canDiscover = !interrupted && allows("editDiscoveryRelays");
  const canSearchDefaults = proposal === null && canDiscover && !allows("useRecommendedRelays");
  const canSuggest = proposal === null && !interrupted && (allows("editRelays") || allows("removeUnusableRelays"));
  const lookupFailed = state.status === "retryableFailure";
  const canReplace =
    allows("editRelays") &&
    (manual && repair
      ? repair.differsFromDefaults
      : inbox && lookupFailed && proposal === null && !allows("useRecommendedRelays"));

  const primary = ((): RelayAction | null => {
    if (interrupted) return allows("retry") ? "retry" : null;
    if (manual) return canEdit ? "edit" : null;
    if (invalid && canEdit) return "edit";
    if (proposal !== null && allows("approveRepair") && !invalid) return "approve";
    if (allows("useRecommendedRelays")) return "defaults";
    if (canSuggest) return "suggest";
    if (canSearchDefaults) return "searchDefaults";
    if (allows("retry")) return "retry";
    return canEdit ? "edit" : null;
  })();
  const offersWith = (first: RelayAction | null): RelayOffers => {
    const secondary: RelayAction[] = [];
    if ((first === "searchDefaults" || first === "suggest") && allows("retry")) secondary.push("retry");
    if (first === "suggest" && canSearchDefaults) secondary.push("searchDefaults");
    if (canSuggest && first !== "suggest") secondary.push("suggest");
    if (canReplace) secondary.push("replaceWithDefaults");
    if (canEdit && first !== "edit") secondary.push("edit");
    if (canDiscover) secondary.push("discovery");
    if (proposal !== null && allows("cancelRepair")) secondary.push("discard");
    return { primary: first, secondary };
  };
  const offers = offersWith(primary);
  const stuck = offers.primary === null && offers.secondary.length === 0;

  const status: RelayStepStatus = interrupted
    ? "interrupted"
    : manual
      ? "manualReview"
      : invalid
        ? "invalid"
        : proposal
          ? "review"
          : "relays";
  const titles: Record<RelayStepStatus, RelayTitle> = {
    relays: inbox
      ? "inboxYours"
      : allows("useRecommendedRelays")
        ? "setUp"
        : allows("editRelays")
          ? "attention"
          : "notFound",
    review: "review",
    manualReview: "manual",
    invalid: inbox ? "attention" : "checkAddresses",
    interrupted: "interrupted",
  };
  const explanation: RelayExplanation[] = stuck
    ? ["cannotContinue", ...(proposal ? (["unfinishedBelow"] as const) : [])]
    : [
        interrupted
          ? "interrupted"
          : invalid
            ? "invalid"
            : manual
              ? "manual"
              : inbox
                ? "inboxExplained"
                : proposal
                  ? "checkUses"
                  : allows("useRecommendedRelays")
                    ? "setUp"
                    : allows("editRelays")
                      ? "attention"
                      : "notFound",
      ];
  const publication = canSearchDefaults
    ? "searchPublishesNothing"
    : invalid || manual || stuck
      ? null
      : repair
        ? "onlyChanges"
        : proposal
          ? "replaces"
          : allows("useRecommendedRelays")
            ? "adds"
            : null;
  const lists: RelayStepList[] = repair
    ? []
    : proposal
      ? proposedLists(proposal, inbox)
      : canSearchDefaults
        ? [{ title: "toSearch", entries: defaults.inboxRelays.map((it) => entry(it, null)) }]
        : allows("useRecommendedRelays")
          ? [
              {
                title: "defaults",
                entries: (inbox ? defaults.inboxRelays : defaults.relays).map((it) => entry(it, inbox ? null : "readWrite")),
              },
            ]
          : [];
  const inconclusive = proposal?.inconclusive ?? false;
  const asksFirst = (["approve", "edit", "replaceWithDefaults", "discard"] as const).filter((action) =>
    action === "approve" ? inconclusive : !manual && (action !== "edit" || proposal !== null),
  );

  return {
    interrupted,
    invalid,
    canEdit,
    offers,
    editFirst: canEdit ? offersWith("edit") : offers,
    stuck,
    editsDirectly: editsCurrent && allows("editRelays"),
    status,
    title: titles[status],
    explanation,
    findings: relayFindingLines(state.findings, actions),
    publication,
    lists,
    inconclusive,
    asksFirst,
  };
}

const listIssues: Partial<Record<OnboardingFinding["issue"], ListIssue>> = {
  noUsableRoute: "noRoute",
  missing: "missing",
  malformed: "malformed",
  tooManyRelays: "tooMany",
  discoveryIncomplete: "search",
  unreachable: "unreachable",
  timedOut: "unreachable",
  recordChanged: "changed",
  publicationFailed: "unpublished",
};

const relayIssues: Partial<Record<OnboardingFinding["issue"], RelayIssue>> = {
  unreachable: "unreachable",
  timedOut: "timedOut",
  authenticationRequired: "authentication",
  paymentRequired: "payment",
  accessRestricted: "restricted",
  retiredRelay: "retired",
  unsafeRelay: "unsafe",
};

function listLine({ issue }: OnboardingFinding): RelayFindingLine {
  const of = listIssues[issue];
  return of ? { type: "list", issue: of } : { type: "issue", issue, address: null };
}

function relayLine(finding: OnboardingFinding, endpoint: string): RelayFindingLine {
  const relay = relayHost(endpoint);
  const { issue, context } = finding;
  if (!relay) return { type: "issue", issue, address: null };
  const of = issue === "invalidRelay" ? (context === "publishedDeclaration" ? "invalid" : "refused") : relayIssues[issue];
  return of ? { type: "relay", issue: of, relay } : { type: "issue", issue, address: relay };
}

function relayFindingLines(findings: OnboardingFinding[], actions: OnboardingAction[]): RelayFindingLine[] {
  const problems = findings.filter(({ issue, outcome }) => issue !== "inspectionCompleted" && outcome !== "success");
  const isLookup = ({ context }: OnboardingFinding) => context === "recordDiscovery" || context === "repairApproval";
  const ofList = problems.filter((it) => !isLookup(it));
  const ofLookup = problems.filter(isLookup);
  const render = (group: OnboardingFinding[]): RelayFindingLine[] => [
    ...group.filter(({ endpoint }) => endpoint === null).map(listLine),
    ...group.flatMap((it) => (it.endpoint === null ? [] : [relayLine(it, it.endpoint)])),
  ];
  const lines = render(ofList);
  const routeFailed = ofList.some(
    ({ issue, context, endpoint }) => issue === "noUsableRoute" || (context === "declaredRoute" && endpoint !== null),
  );
  if (routeFailed) {
    const advice = actions.includes("useRecommendedRelays")
      ? "defaults"
      : actions.includes("editRelays")
        ? "edit"
        : "elsewhere";
    lines.push({ type: "advice", advice });
  }
  if (ofLookup.some(({ endpoint }) => endpoint !== null)) lines.push({ type: "list", issue: "search" });
  const all = [...lines, ...render(ofLookup)];
  return all.filter((line, index) => all.findIndex((it) => JSON.stringify(it) === JSON.stringify(line)) === index);
}
