// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupProfilePresentation.swift,
// AccountSetupRelayStepPresentation.swift, AccountSetupRelayStepView.swift, AccountSetupRelayFindingPresentation.swift,
// AccountSetupModel.swift (AccountSetupInput), whitenoise-ios/Shared/AppContainerConfig.swift (RelayURL) and
// whitenoise-mac/whitenoise-mac/Features/Onboarding/AccountSetupStepPlans.swift. Without what edits or repairs a list, and
// without other relays to search: those are #217's.
// What the profile's and the relays' screens offer for a snapshot.
import type {
  OnboardingAction,
  OnboardingFinding,
  OnboardingRepairProposal,
  OnboardingSnapshot,
  UserProfile,
} from "../../../backend/backend";
import type { MessageKey } from "../../../i18n";
import { displayName, isNonPublicHost, isNonPublicRelayHost, multilineText } from "../sanitize";
import type { SetupFailure } from "./accountSetup";
import { accountRelays, inboxRelays } from "./defaultRelays";
import { distinct, issueText, type Line, plainLine, stepOf } from "./presentation";

/** MDK takes neither an approval nor a withdrawal: its publication was begun, and is finished with a retry. */
const isBegun = (proposal: OnboardingRepairProposal | null, actions: OnboardingAction[]) =>
  proposal !== null && !actions.includes("approveRepair") && !actions.includes("cancelRepair");

const proposalOf = ({ proposal }: OnboardingSnapshot, step: OnboardingRepairProposal["step"]) =>
  proposal?.step === step ? proposal : null;

export interface ProfilePlan {
  /** What a proposal would publish, to fill the form with. */
  profile: UserProfile | null;
  interrupted: boolean;
  primary: "save" | "retry" | null;
  canSkip: boolean;
  canDiscard: boolean;
  title: MessageKey;
  lines: MessageKey[];
}

export function profilePlan(snapshot: OnboardingSnapshot): ProfilePlan {
  const step = stepOf(snapshot, "profile");
  const actions = step?.actions ?? [];
  const proposal = proposalOf(snapshot, "profile");
  const profile = proposal?.profile ?? null;
  const interrupted = isBegun(proposal, actions);
  const canEdit = !interrupted && (actions.includes("editProfile") || actions.includes("approveRepair"));
  const canSkip = !interrupted && actions.includes("continueWithout");
  const primary = canEdit ? "save" : actions.includes("retry") ? "retry" : null;
  const plan = { profile, interrupted, primary, canSkip, canDiscard: actions.includes("cancelRepair") } as const;
  const title: MessageKey = interrupted
    ? "onboarding.profile-interrupted"
    : profile
      ? "onboarding.profile-review"
      : canEdit
        ? "onboarding.profile-add"
        : "onboarding.profile-not-loaded";
  if (!primary && !canSkip) return { ...plan, title, lines: ["onboarding.setup-cannot-continue"] };
  if (interrupted) return { ...plan, title, lines: ["onboarding.profile-interrupted-text"] };
  if (profile) return { ...plan, title, lines: ["onboarding.profile-review-text"] };
  if (canEdit) return { ...plan, title, lines: ["onboarding.profile-add-text"] };
  const lookups: Partial<Record<OnboardingFinding["issue"], MessageKey>> = {
    timedOut: "onboarding.profile-timed-out",
    unreachable: "onboarding.profile-unreachable",
    malformed: "onboarding.profile-malformed",
  };
  const lookup = step?.findings.map(({ issue }) => lookups[issue]).find(Boolean);
  return {
    ...plan,
    title,
    lines: [
      lookup ?? "onboarding.profile-failed",
      canSkip ? "onboarding.profile-retry-or-skip" : "onboarding.profile-retry",
    ],
  };
}

/** What Save publishes. What the form does not show stays as it was. `null` without a name. */
export function profileToSave(name: string, about: string, existing: UserProfile | null): UserProfile | null {
  const shown = displayName(name);
  if (shown === null) return null;
  return {
    name: shown,
    displayName: shown,
    about: multilineText(about),
    picture: existing?.picture ?? null,
    banner: existing?.banner ?? null,
    nip05: existing?.nip05 ?? null,
    lud16: existing?.lud16 ?? null,
  };
}

export type RelayStep = "relays" | "inboxRelays";
export type RelayAction = "approve" | "defaults" | "searchDefaults" | "retry" | "discard";

export interface RelayEntry {
  address: string;
  /** None for inbox relays. */
  role: MessageKey | null;
}

export interface RelayPlan {
  proposal: OnboardingRepairProposal | null;
  primary: RelayAction | null;
  secondary: RelayAction[];
  /** Nothing is offered: only the sign-in can be cancelled. */
  stuck: boolean;
  /** What the title tells of is an error. */
  isProblem: boolean;
  /** What discarding loses is asked about first. */
  confirmsDiscard: boolean;
  title: MessageKey;
  lines: Line[];
  /** What pressing the primary action publishes. */
  publication: MessageKey | null;
  list: { title: MessageKey; entries: RelayEntry[] } | null;
  /** Building the proposal, a relay that may hold newer settings did not answer. */
  inconclusive: boolean;
}

const maxRelayBytes = 2048;

function isSafeRelay(address: string): boolean {
  if (new TextEncoder().encode(address).length > maxRelayBytes) return false;
  if (/[\p{Cc}\p{Cf}\s]/u.test(address) || !URL.canParse(address)) return false;
  // As it is written: an URL respells an unusual spelling of an IPv4 address.
  const host = /^wss:\/\/([^/?#\\]+)/i.exec(address)?.[1]?.replace(/:\d*$/, "");
  if (!host || (!host.startsWith("[") && isNonPublicHost(host))) return false;
  const { username, password, hostname } = new URL(address);
  return !username && !password && !isNonPublicRelayHost(hostname);
}

/** MDK caps a list at this many addresses. */
const maxRelays = 16;

/** Whether the whole list can be shown for what it is. One address that cannot hides nothing: it stops the rest. */
export function isValidRelayProposal({ step, readRelays, writeRelays }: OnboardingRepairProposal): boolean {
  const all = new Set([...readRelays, ...writeRelays]);
  if (all.size > maxRelays || ![...all].every(isSafeRelay)) return false;
  return step === "inboxRelays" ? writeRelays.length === 0 && readRelays.length > 0 : writeRelays.length > 0;
}

function role(reads: boolean, writes: boolean): MessageKey {
  if (reads && writes) return "onboarding.relay-read-write";
  return writes ? "onboarding.relay-write" : "onboarding.relay-read";
}

const shownAddress = (address: string) => plainLine(address, 512) ?? "";

export function relayEntries({ readRelays, writeRelays }: OnboardingRepairProposal, step: RelayStep): RelayEntry[] {
  return [...new Set([...readRelays, ...writeRelays])].map((address) => ({
    address: shownAddress(address),
    role: step === "inboxRelays" ? null : role(readRelays.includes(address), writeRelays.includes(address)),
  }));
}

export function relayPlan(snapshot: OnboardingSnapshot, step: RelayStep): RelayPlan {
  const state = stepOf(snapshot, step);
  const actions = state?.actions ?? [];
  const allows = (action: OnboardingAction) => actions.includes(action);
  const inbox = step === "inboxRelays";
  const proposal = proposalOf(snapshot, step);
  const manual = proposal?.relayRepair?.mode === "manualReview";
  const interrupted = !manual && isBegun(proposal, actions);
  const valid = proposal !== null && isValidRelayProposal(proposal);
  const invalid = proposal !== null && !manual && !valid;
  // What a repair of single entries changes is #217's to show, and nobody approves what they have not seen.
  const canApprove = valid && !proposal.relayRepair;
  const canDiscard = proposal !== null && allows("cancelRepair");
  const canSearch = proposal === null && allows("editDiscoveryRelays") && !allows("useRecommendedRelays");

  let primary: RelayAction | null = null;
  if (proposal && !interrupted) primary = canApprove && allows("approveRepair") ? "approve" : null;
  else if (!interrupted && allows("useRecommendedRelays")) primary = "defaults";
  else if (canSearch) primary = "searchDefaults";
  else if (allows("retry")) primary = "retry";

  const secondary: RelayAction[] = [];
  // Searching the defaults leaves the public indexers out; until then the broader search stays on offer.
  if (primary === "searchDefaults" && allows("retry")) secondary.push("retry");
  if (canDiscard) secondary.push("discard");

  const stuck = primary === null && secondary.length === 0;
  return {
    proposal,
    primary,
    secondary,
    stuck,
    isProblem: interrupted || invalid,
    // A manual review has no change to lose.
    confirmsDiscard: !manual,
    title: relayTitle(),
    lines: relayLines(),
    publication: relayPublication(),
    list: relayList(),
    inconclusive: proposal?.inconclusive ?? false,
  };

  function relayTitle(): MessageKey {
    if (interrupted) return "onboarding.relays-interrupted";
    if (manual) return "onboarding.relays-manual";
    if (invalid) return inbox ? "onboarding.relays-attention" : "onboarding.relays-check-addresses";
    if (proposal) return "onboarding.relays-review";
    if (inbox) return "onboarding.inbox-yours";
    if (allows("useRecommendedRelays")) return "onboarding.relays-set-up";
    return allows("editRelays") ? "onboarding.relays-attention" : "onboarding.relays-not-found";
  }

  function relayLines(): Line[] {
    const findings = relayFindingLines(step, state?.findings ?? [], actions);
    const one = (text: MessageKey): Line[] => [{ text }, ...findings];
    if (interrupted && !stuck) return one(inbox ? "onboarding.inbox-interrupted-text" : "onboarding.relays-interrupted-text");
    if (stuck) {
      const unfinished: Line[] = interrupted ? [{ text: "onboarding.relays-unfinished-below" }] : [];
      return [{ text: "onboarding.setup-cannot-continue" }, ...unfinished, ...findings];
    }
    if (manual) return one("onboarding.relays-manual-text");
    if (invalid) return one(inbox ? "onboarding.inbox-invalid-text" : "onboarding.relays-invalid-text");
    if (proposal && !primary) return one("onboarding.relays-repair-text");
    if (inbox) return one("onboarding.inbox-explained");
    if (proposal) return one("onboarding.relays-check-uses");
    if (allows("useRecommendedRelays")) return one("onboarding.relays-set-up-text");
    return one(allows("editRelays") ? "onboarding.relays-attention-text" : "onboarding.relays-not-found-text");
  }

  function relayPublication(): MessageKey | null {
    if (canSearch && primary === "searchDefaults") return "onboarding.relays-search-explained";
    if (primary === "approve") return inbox ? "onboarding.inbox-replaces" : "onboarding.relays-replaces";
    if (primary === "defaults") return inbox ? "onboarding.inbox-adds" : "onboarding.relays-adds";
    return null;
  }

  function relayList(): RelayPlan["list"] {
    if (proposal) {
      const entries = relayEntries(proposal, step);
      if (!entries.length) return null;
      return { title: inbox ? "onboarding.inbox-proposed" : "onboarding.relays-proposed", entries };
    }
    if (primary === "searchDefaults") {
      return { title: "onboarding.relays-to-search", entries: inboxRelays.map((address) => ({ address, role: null })) };
    }
    if (primary === "defaults") {
      const defaults = inbox ? inboxRelays : accountRelays;
      return {
        title: "onboarding.relays-defaults",
        entries: defaults.map((address) => ({ address, role: inbox ? null : role(true, true) })),
      };
    }
    return null;
  }
}

export function relayActionTitle(action: RelayAction, step: RelayStep): MessageKey {
  switch (action) {
    case "approve":
      return step === "inboxRelays" ? "onboarding.use-these-relays" : "onboarding.save-relays";
    case "defaults":
      return "onboarding.use-defaults";
    case "searchDefaults":
      return "onboarding.search-defaults";
    case "retry":
      return "onboarding.try-again";
    case "discard":
      return "onboarding.discard-changes";
  }
}

/** A failed action on a relay step, by what it was. */
export function relayFailure(failure: SetupFailure, action: RelayAction | null): { title: MessageKey; text: MessageKey } {
  if (failure === "settingsChanged") return { title: "onboarding.relays-changed", text: "onboarding.relays-changed-text" };
  const own: Record<RelayAction, { title: MessageKey; text: MessageKey }> = {
    approve: { title: "onboarding.relays-not-saved", text: "onboarding.relays-not-saved-text" },
    defaults: { title: "onboarding.relays-not-saved", text: "onboarding.relays-not-saved-text" },
    searchDefaults: { title: "onboarding.relays-not-found", text: "onboarding.setup-not-found" },
    retry: { title: "onboarding.relays-not-checked", text: "onboarding.relays-not-checked-text" },
    discard: { title: "onboarding.relays-not-discarded", text: "onboarding.relays-not-discarded-text" },
  };
  if (action === null) return { title: "onboarding.setup-not-continued", text: "onboarding.setup-step-failed" };
  const { title, text } = own[action];
  return { title, text: failure === "tooLarge" ? "errors.too-large-other" : text };
}

/** The relay's host as text: what a relay list says about itself is not to be trusted. */
export function relayHost(endpoint: string): string | null {
  const bounded = [...endpoint].slice(0, 512).join("").trim();
  const host = URL.canParse(bounded) ? new URL(bounded).hostname : "";
  return plainLine(host || bounded, 120);
}

/** What is wrong with the list, then each relay of it, then what to do, then what could not be searched. */
export function relayFindingLines(step: RelayStep, findings: OnboardingFinding[], actions: OnboardingAction[]): Line[] {
  const inbox = step === "inboxRelays";
  const problems = findings.filter(({ issue, outcome }) => issue !== "inspectionCompleted" && outcome !== "success");
  // Relays that were searched need not be in the list.
  const isLookup = ({ context }: OnboardingFinding) => context === "recordDiscovery" || context === "repairApproval";
  const ofList = problems.filter((finding) => !isLookup(finding));
  const ofLookup = problems.filter(isLookup);
  const render = (group: OnboardingFinding[]): Line[] => [
    ...group.filter(({ endpoint }) => endpoint === null).flatMap((finding) => listLine(finding, inbox)),
    ...group.flatMap((finding) => (finding.endpoint === null ? [] : relayLine(finding, finding.endpoint))),
  ];
  const lines = render(ofList);
  const routeFailed = ofList.some(
    ({ issue, context, endpoint }) => issue === "noUsableRoute" || (context === "declaredRoute" && endpoint !== null),
  );
  if (routeFailed) {
    // Only what the step offers is advised.
    if (actions.includes("useRecommendedRelays")) {
      lines.push({ text: inbox ? "onboarding.advice-inbox-defaults" : "onboarding.advice-relays-defaults" });
    } else {
      lines.push({ text: inbox ? "onboarding.advice-inbox-elsewhere" : "onboarding.advice-relays-elsewhere" });
    }
  }
  if (ofLookup.some(({ endpoint }) => endpoint !== null)) {
    lines.push({ text: inbox ? "onboarding.list-inbox-search" : "onboarding.list-relays-search" });
  }
  return distinct([...lines, ...render(ofLookup)]);
}

function plainIssue({ issue }: OnboardingFinding): Line[] {
  const text = issueText[issue];
  return text ? [{ text }] : [];
}

function listLine(finding: OnboardingFinding, inbox: boolean): Line[] {
  const line = (ofInbox: MessageKey, ofRelays: MessageKey): Line[] => [{ text: inbox ? ofInbox : ofRelays }];
  switch (finding.issue) {
    case "noUsableRoute":
      return line("onboarding.list-inbox-no-route", "onboarding.list-relays-no-route");
    case "missing":
      return line("onboarding.list-inbox-missing", "onboarding.list-relays-missing");
    case "malformed":
      return line("onboarding.list-inbox-malformed", "onboarding.list-relays-malformed");
    case "tooManyRelays":
      return line("onboarding.list-inbox-too-many", "onboarding.list-relays-too-many");
    case "discoveryIncomplete":
      return line("onboarding.list-inbox-search", "onboarding.list-relays-search");
    case "unreachable":
    case "timedOut":
      return line("onboarding.list-inbox-unreachable", "onboarding.list-relays-unreachable");
    case "recordChanged":
      return line("onboarding.list-inbox-changed", "onboarding.list-relays-changed");
    case "publicationFailed":
      return line("onboarding.list-inbox-unpublished", "onboarding.list-relays-unpublished");
    default:
      return plainIssue(finding);
  }
}

function relayLine(finding: OnboardingFinding, endpoint: string): Line[] {
  const relay = relayHost(endpoint);
  if (!relay) return plainIssue(finding);
  const line = (text: MessageKey): Line[] => [{ text, values: { relay } }];
  switch (finding.issue) {
    case "unreachable":
      return line("onboarding.relay-unreachable");
    case "timedOut":
      return line("onboarding.relay-timed-out");
    case "authenticationRequired":
      return line("onboarding.relay-authentication");
    case "paymentRequired":
      return line("onboarding.relay-payment");
    case "accessRestricted":
      return line("onboarding.relay-restricted");
    case "invalidRelay":
      // An address in the published list, or a relay that refused the question.
      return line(finding.context === "publishedDeclaration" ? "onboarding.relay-invalid" : "onboarding.relay-refused");
    case "retiredRelay":
      return line("onboarding.relay-retired");
    case "unsafeRelay":
      return line("onboarding.relay-unsafe");
    default:
      return plainIssue(finding).map((it) => ({ ...it, address: relay }));
  }
}
