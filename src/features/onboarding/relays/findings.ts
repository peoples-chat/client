// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupRelayFindingPresentation.swift
// How a relay step words what the core found (core/crates/domain/src/identity/onboarding/relay_plan.rs).
import type { ListIssue, RelayAdvice, RelayFindingLine, RelayIssue } from "../../../backend/backend";
import type { MessageKey } from "../../../i18n";
import { issueText, type Line } from "../setup/presentation";
import type { RelayStep } from "./plan";

const listText: Record<ListIssue, [inbox: MessageKey, relays: MessageKey]> = {
  noRoute: ["onboarding.list-inbox-no-route", "onboarding.list-relays-no-route"],
  missing: ["onboarding.list-inbox-missing", "onboarding.list-relays-missing"],
  malformed: ["onboarding.list-inbox-malformed", "onboarding.list-relays-malformed"],
  tooMany: ["onboarding.list-inbox-too-many", "onboarding.list-relays-too-many"],
  search: ["onboarding.list-inbox-search", "onboarding.list-relays-search"],
  unreachable: ["onboarding.list-inbox-unreachable", "onboarding.list-relays-unreachable"],
  changed: ["onboarding.list-inbox-changed", "onboarding.list-relays-changed"],
  unpublished: ["onboarding.list-inbox-unpublished", "onboarding.list-relays-unpublished"],
};

const relayText: Record<RelayIssue, MessageKey> = {
  unreachable: "onboarding.relay-unreachable",
  timedOut: "onboarding.relay-timed-out",
  authentication: "onboarding.relay-authentication",
  payment: "onboarding.relay-payment",
  restricted: "onboarding.relay-restricted",
  invalid: "onboarding.relay-invalid",
  refused: "onboarding.relay-refused",
  retired: "onboarding.relay-retired",
  unsafe: "onboarding.relay-unsafe",
};

const adviceText: Record<RelayAdvice, [inbox: MessageKey, relays: MessageKey]> = {
  defaults: ["onboarding.advice-inbox-defaults", "onboarding.advice-relays-defaults"],
  edit: ["relaySetup.advice-inbox-edit", "relaySetup.advice-relays-edit"],
  elsewhere: ["onboarding.advice-inbox-elsewhere", "onboarding.advice-relays-elsewhere"],
};

/** What is wrong with the list, then each relay of it, then what to do, then what could not be searched. */
export function relayFindingLines(step: RelayStep, lines: RelayFindingLine[]): Line[] {
  const ofStep = ([inbox, relays]: [MessageKey, MessageKey]) => (step === "inboxRelays" ? inbox : relays);
  return lines.flatMap((line): Line[] => {
    switch (line.type) {
      case "list":
        return [{ text: ofStep(listText[line.issue]) }];
      case "relay":
        return [{ text: relayText[line.issue], values: { relay: line.relay } }];
      case "advice":
        return [{ text: ofStep(adviceText[line.advice]) }];
      case "issue": {
        const text = issueText[line.issue];
        if (!text) return [];
        return [line.address ? { text, address: line.address } : { text }];
      }
    }
  });
}
