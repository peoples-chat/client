// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupRelayFindingPresentation.swift
// What a relay step's findings say.
import type { OnboardingAction, OnboardingFinding } from "../../../backend/backend";
import type { MessageKey } from "../../../i18n";
import { distinct, issueText, type Line, plainLine } from "../setup/presentation";
import type { RelayStep } from "./plan";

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
    } else if (actions.includes("editRelays")) {
      lines.push({ text: inbox ? "relaySetup.advice-inbox-edit" : "relaySetup.advice-relays-edit" });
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
