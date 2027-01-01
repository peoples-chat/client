// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupRelayRepairPresentation.swift
// What came of an edit. A repair's changes entry by entry, and whether it can be approved, are the core's
// (`OnboardingRelayRepair`).
import type { OnboardingSnapshot } from "../../../backend/backend";
import { stepOf } from "../setup/presentation";
import type { RelayStep } from "./plan";

/** What came of an edit: a change to review, the list as it was, or nothing. */
export function editOutcome(snapshot: OnboardingSnapshot, step: RelayStep, failed: boolean): "review" | "unchanged" | "failed" {
  const { proposal } = snapshot;
  const actions = stepOf(snapshot, step)?.actions;
  if (failed || proposal?.step !== step || !actions) return "failed";
  if (proposal.relayRepair?.mode === "manualReview" && actions.includes("editRelays")) return "unchanged";
  return actions.includes("approveRepair") ? "review" : "failed";
}
