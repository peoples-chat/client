// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupPresentation.swift,
// AccountSetupCheckPresentation.swift, AccountSetupDeviceNoticePresentation.swift,
// AccountSetupProfilePresentation.swift and
// whitenoise-mac/whitenoise-mac/Features/Onboarding/AccountSetupStepPlans.swift
// The fake's copy of what the core adds to a setup for its screens
// (core/crates/domain/src/identity/onboarding/plans.rs).
import type {
  CheckState,
  FindingLine,
  OnboardingFinding,
  OnboardingSingleDeviceNotice,
  OnboardingSnapshot,
  OnboardingStep,
  OnboardingStepState,
  ProfileLine,
  ProfilePlan,
} from "../backend";
import { plainLine } from "../../features/onboarding/setup/presentation";
import { relayPlan } from "./relayPlan";

/** A step as MDK has it. */
export type FakeStep = Omit<OnboardingStepState, "check" | "failed" | "lines" | "relayPlan">;

function checkOf({ step, status, actions }: FakeStep): CheckState {
  switch (status) {
    case "pending":
    case "checking":
    case "passed":
    case "skipped":
      return status;
    default:
      if (step === "singleDevice" && actions.includes("continueAnyway")) return "acknowledgment";
      if ((step === "profile" || step === "follows") && actions.includes("continueWithout")) return "optionalReview";
      return "requiredFix";
  }
}

function findingLines(findings: OnboardingFinding[]): FindingLine[] {
  const lines: FindingLine[] = [];
  for (const { issue, endpoint } of findings) {
    if (issue === "inspectionCompleted") continue;
    const address = endpoint === null ? null : plainLine(endpoint, 200);
    if (!lines.some((it) => it.issue === issue && it.address === address)) lines.push({ issue, address });
  }
  return lines;
}

export const plannedStep = (step: FakeStep): OnboardingStepState => ({
  ...step,
  check: checkOf(step),
  failed: step.status === "retryableFailure" || (step.step === "keyPackage" && step.status === "waitingForSigner"),
  lines: findingLines(step.findings),
  relayPlan: null,
});

const isComplete = ({ status }: FakeStep) => status === "passed" || status === "skipped";
const needsAttention = (check: CheckState) =>
  check === "optionalReview" || check === "requiredFix" || check === "acknowledgment";

export function stepToReview(snapshot: OnboardingSnapshot, busy: boolean, connected: boolean): OnboardingStep | null {
  if (!connected || busy || snapshot.ready || snapshot.cancellationPending) return null;
  const step = snapshot.steps.find((it) => !isComplete(it));
  return step && needsAttention(checkOf(step)) ? step.step : null;
}

export function checksStopped(snapshot: OnboardingSnapshot): boolean {
  if (snapshot.ready || snapshot.cancellationPending) return false;
  const step = snapshot.steps.find((it) => !isComplete(it));
  return step?.status === "pending" || step?.status === "checking";
}

const lookups: Partial<Record<OnboardingFinding["issue"], ProfileLine>> = {
  timedOut: "timedOut",
  unreachable: "unreachable",
  malformed: "malformed",
};

function profilePlan(snapshot: Pick<OnboardingSnapshot, "steps" | "proposal">): ProfilePlan {
  const step = snapshot.steps.find((it) => it.step === "profile");
  const actions = step?.actions ?? [];
  const proposal = snapshot.proposal?.step === "profile" ? snapshot.proposal : null;
  const profile = proposal?.profile ?? null;
  const interrupted = proposal !== null && !actions.includes("approveRepair") && !actions.includes("cancelRepair");
  const canEdit = !interrupted && (actions.includes("editProfile") || actions.includes("approveRepair"));
  const canSkip = !interrupted && actions.includes("continueWithout");
  const primary = canEdit ? "save" : actions.includes("retry") ? "retry" : null;
  const title = interrupted ? "interrupted" : profile ? "review" : canEdit ? "add" : "notLoaded";
  const lookup = step?.findings.map(({ issue }) => lookups[issue]).find(Boolean);
  const lines: ProfileLine[] =
    !primary && !canSkip
      ? ["cannotContinue"]
      : interrupted
        ? ["interrupted"]
        : profile
          ? ["review"]
          : canEdit
            ? ["add"]
            : [lookup ?? "failed", canSkip ? "retryOrSkip" : "retry"];
  return { profile, interrupted, primary, canSkip, canDiscard: actions.includes("cancelRepair"), title, lines };
}

type FakeNotice = Omit<OnboardingSingleDeviceNotice, "otherPublishedAt">;

/** Relays name these dates: a missing one is 0, and one in the future is not shown. */
export function plannedNotice(notice: FakeNotice, now = Date.now() / 1000): OnboardingSingleDeviceNotice {
  const dates = notice.otherPackages.map(({ publishedAt }) => publishedAt).filter((at) => at > 0 && at <= now);
  return { ...notice, otherPublishedAt: dates.length ? Math.max(...dates) : null };
}

/** A setup as MDK has it, with or without what the core adds for its screens. */
export type FakeSetup = Omit<OnboardingSnapshot, "steps" | "singleDeviceNotice" | "profilePlan"> & {
  steps: FakeStep[];
  singleDeviceNotice: FakeNotice | null;
};

export function planned(setup: FakeSetup): OnboardingSnapshot {
  const steps = setup.steps.map((step) => {
    const planned = plannedStep(step);
    const relays = step.step === "relays" || step.step === "inboxRelays";
    return relays ? { ...planned, relayPlan: relayPlan(step, setup.proposal, setup.defaultRelays) } : planned;
  });
  const notice = setup.singleDeviceNotice;
  return {
    ...setup,
    steps,
    singleDeviceNotice: notice && plannedNotice(notice),
    profilePlan: profilePlan({ steps, proposal: setup.proposal }),
  };
}
