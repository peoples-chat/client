// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupProfilePresentation.swift and
// whitenoise-mac/whitenoise-mac/Features/Onboarding/AccountSetupStepPlans.swift
// How the profile's screen words what the core offers. The relays' is in ../relays/plan.ts.
import type {
  OnboardingAction,
  OnboardingRepairProposal,
  OnboardingSnapshot,
  ProfileLine,
  ProfileTitle,
  UserProfile,
} from "../../../backend/backend";
import type { MessageKey } from "../../../i18n";
import { displayName, multilineText } from "../sanitize";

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

const titleText: Record<ProfileTitle, MessageKey> = {
  interrupted: "onboarding.profile-interrupted",
  review: "onboarding.profile-review",
  add: "onboarding.profile-add",
  notLoaded: "onboarding.profile-not-loaded",
};

const lineText: Record<ProfileLine, MessageKey> = {
  cannotContinue: "onboarding.setup-cannot-continue",
  interrupted: "onboarding.profile-interrupted-text",
  review: "onboarding.profile-review-text",
  add: "onboarding.profile-add-text",
  timedOut: "onboarding.profile-timed-out",
  unreachable: "onboarding.profile-unreachable",
  malformed: "onboarding.profile-malformed",
  failed: "onboarding.profile-failed",
  retryOrSkip: "onboarding.profile-retry-or-skip",
  retry: "onboarding.profile-retry",
};

export function profilePlan({ profilePlan: plan }: OnboardingSnapshot): ProfilePlan {
  return { ...plan, title: titleText[plan.title], lines: plan.lines.map((line) => lineText[line]) };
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
