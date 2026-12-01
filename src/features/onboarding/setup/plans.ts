// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupProfilePresentation.swift and
// whitenoise-mac/whitenoise-mac/Features/Onboarding/AccountSetupStepPlans.swift
// What the profile's screen offers for a snapshot. The relays' is in ../relays/plan.ts.
import type {
  OnboardingAction,
  OnboardingFinding,
  OnboardingRepairProposal,
  OnboardingSnapshot,
  UserProfile,
} from "../../../backend/backend";
import type { MessageKey } from "../../../i18n";
import { displayName, multilineText } from "../sanitize";
import { stepOf } from "./presentation";

/** MDK takes neither an approval nor a withdrawal: its publication was begun, and is finished with a retry. */
export const isBegun = (proposal: OnboardingRepairProposal | null, actions: OnboardingAction[]) =>
  proposal !== null && !actions.includes("approveRepair") && !actions.includes("cancelRepair");

export const proposalOf = ({ proposal }: OnboardingSnapshot, step: OnboardingRepairProposal["step"]) =>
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
