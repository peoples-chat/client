// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupPresentation.swift,
// AccountSetupWayForward.swift, AccountSetupDeviceNoticePresentation.swift, AccountSetupCheckPresentation.swift and
// whitenoise-mac/whitenoise-mac/Features/Onboarding/AccountSetupGuide.swift
// What the checklist and the steps without a form of their own say about a snapshot. Nothing here is kept.
import type {
  OnboardingAction,
  OnboardingFinding,
  OnboardingIssue,
  OnboardingSingleDeviceNotice,
  OnboardingSnapshot,
  OnboardingStep,
  OnboardingStepState,
} from "../../../backend/backend";
import type { MessageKey } from "../../../i18n";
import { isDurablyReady, type SetupFailure, type SetupState } from "./accountSetup";

export const stepTitle: Record<OnboardingStep, MessageKey> = {
  profile: "onboarding.your-profile",
  follows: "onboarding.step-follows",
  relays: "onboarding.step-relays",
  inboxRelays: "onboarding.step-inbox",
  singleDevice: "onboarding.step-device",
  keyPackage: "onboarding.step-messaging",
};

/** A row of the checklist: its words don't say "relays" (UI spec U9, #433). A step's own screen keeps `stepTitle`. */
export const rowTitle: Record<OnboardingStep, MessageKey> = { ...stepTitle, relays: "onboarding.check-connection" };

export const failureText: Record<SetupFailure, MessageKey> = {
  settingsChanged: "onboarding.setup-changed",
  operation: "onboarding.setup-step-failed",
  updatesStopped: "onboarding.setup-updates-stopped",
  loadChecks: "onboarding.setup-load-failed",
  closeSignIn: "onboarding.setup-close-failed",
  refreshAccounts: "onboarding.setup-refresh-failed",
  tooLarge: "errors.too-large-other",
};

export type CheckState =
  | "pending"
  | "checking"
  | "passed"
  | "skipped"
  | "optionalReview"
  | "requiredFix"
  | "acknowledgment";

export const checkText: Record<CheckState, MessageKey> = {
  pending: "onboarding.check-pending",
  checking: "onboarding.check-checking",
  passed: "onboarding.check-passed",
  skipped: "onboarding.check-skipped",
  optionalReview: "onboarding.check-optional",
  requiredFix: "onboarding.check-fix",
  acknowledgment: "onboarding.check-acknowledge",
};

export const isComplete = ({ status }: OnboardingStepState): boolean => status === "passed" || status === "skipped";

export const needsAttention = (state: CheckState): boolean =>
  state === "optionalReview" || state === "requiredFix" || state === "acknowledgment";

export const stepOf = (snapshot: OnboardingSnapshot, step: OnboardingStep): OnboardingStepState | undefined =>
  snapshot.steps.find((it) => it.step === step);

export function checkState(step: OnboardingStepState): CheckState {
  switch (step.status) {
    case "pending":
    case "checking":
    case "passed":
    case "skipped":
      return step.status;
    default:
      if (step.step === "singleDevice" && step.actions.includes("continueAnyway")) return "acknowledgment";
      // Skipping is only spoken of when it is offered.
      if ((step.step === "profile" || step.step === "follows") && step.actions.includes("continueWithout")) {
        return "optionalReview";
      }
      return "requiredFix";
  }
}

/** The first unfinished step, once it waits for the user. Later ones are not reviewed out of order. */
export function stepToReview(snapshot: OnboardingSnapshot, busy: boolean, connected: boolean): OnboardingStep | null {
  if (!connected || busy || snapshot.ready || snapshot.cancellationPending) return null;
  const step = snapshot.steps.find((it) => !isComplete(it));
  return step && needsAttention(checkState(step)) ? step.step : null;
}

/** The notice about this device has no row where it is acknowledged without a screen, unless that failed. */
export function visibleSteps(
  steps: OnboardingStepState[],
  linksDevices: boolean,
  review: OnboardingStep | null,
): OnboardingStepState[] {
  return linksDevices ? steps.filter(({ step }) => step !== "singleDevice" || review === "singleDevice") : steps;
}

/** The checks stopped before a step that still waits or is being checked, with nothing running. */
export function needsCheckAgain({ snapshot, running, connected, failure, cancelled }: SetupState): boolean {
  if (!connected || running !== null || failure !== null || cancelled) return false;
  if (snapshot.ready || snapshot.cancellationPending) return false;
  const step = snapshot.steps.find((it) => !isComplete(it));
  return step?.status === "pending" || step?.status === "checking";
}

/** The checklist's title and the text under it. */
export function header(state: SetupState): { title: MessageKey; text: MessageKey } {
  const { snapshot, failure } = state;
  if (failure) {
    return {
      title: failure === "closeSignIn" ? "onboarding.setup-not-closed" : "onboarding.setup-not-continued",
      text: failureText[failure],
    };
  }
  if (state.cancelled) return { title: "onboarding.setup-cancelled", text: "onboarding.setup-cancelled-text" };
  if (snapshot.cancellationPending || state.running === "cancel") {
    return { title: "onboarding.setup-closing", text: "onboarding.setup-closing-text" };
  }
  // Unasked, the chats open without a press (#433).
  if (state.opening || (isDurablyReady(snapshot) && !state.asked)) {
    return { title: "onboarding.setup-ready", text: "onboarding.setup-opening" };
  }
  if (isDurablyReady(snapshot)) return { title: "onboarding.setup-ready", text: "onboarding.setup-ready-text" };
  if (needsCheckAgain(state)) return { title: "onboarding.setup-unfinished", text: "onboarding.setup-unfinished-text" };
  if (stepToReview(snapshot, state.running !== null, state.connected)) {
    return { title: "onboarding.setup-more", text: "onboarding.setup-more-text" };
  }
  return { title: "onboarding.setup-checking", text: "onboarding.setup-checking-text" };
}

export const issueText: Record<OnboardingIssue, MessageKey | null> = {
  missing: "onboarding.issue-missing",
  malformed: "onboarding.issue-malformed",
  futureDated: "onboarding.issue-future",
  invalidRelay: "onboarding.issue-invalid-relay",
  retiredRelay: "onboarding.issue-retired-relay",
  unsafeRelay: "onboarding.issue-unsafe-relay",
  unreachable: "onboarding.issue-unreachable",
  timedOut: "onboarding.issue-timed-out",
  authenticationRequired: "onboarding.issue-authentication",
  paymentRequired: "onboarding.issue-payment",
  accessRestricted: "onboarding.issue-restricted",
  noUsableRoute: "onboarding.issue-no-route",
  publicationFailed: "onboarding.issue-publication",
  signerUnavailable: "errors.signer-unavailable",
  signerRejected: "errors.signer-rejected",
  recordChanged: "onboarding.issue-changed",
  interrupted: "onboarding.issue-interrupted",
  tooManyRelays: "onboarding.issue-too-many",
  multiDeviceUnsupported: "onboarding.issue-multi-device",
  otherInstallationPossible: "onboarding.issue-other-installation",
  discoveryIncomplete: "onboarding.issue-discovery",
  // A relay that answered is no problem, and no proof that it takes what is published.
  inspectionCompleted: null,
  // White Noise: AccountSetupPresentation.swift `issue(_:)`, `.rateLimited`.
  rateLimited: "onboarding.issue-rate-limited",
};

/** A line of a step's explanation. Addresses come from relays: plain text, bounded and without invisible characters. */
export interface Line {
  text: MessageKey;
  values?: Record<string, string>;
  address?: string;
}

/** Without controls and format characters, and at most `maxLength` long. `null` when nothing is left. */
export function plainLine(raw: string, maxLength: number): string | null {
  const characters = [...raw];
  const line = characters
    .slice(0, maxLength)
    .join("")
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "")
    .trim();
  if (!line) return null;
  return characters.length > maxLength ? `${line}…` : line;
}

export function distinct(lines: Line[]): Line[] {
  const seen = new Set<string>();
  return lines.filter((line) => {
    const key = JSON.stringify(line);
    return !seen.has(key) && seen.add(key);
  });
}

export function findingLines(findings: OnboardingFinding[]): Line[] {
  return distinct(
    findings.flatMap(({ issue, endpoint }): Line[] => {
      const text = issueText[issue];
      if (!text) return [];
      const address = endpoint === null ? null : plainLine(endpoint, 200);
      return [address ? { text, address } : { text }];
    }),
  );
}

export interface DeviceNotice {
  action: MessageKey;
  /** `null` until MDK looked. To find nothing proves nothing. */
  finding: Line | null;
  /** Each sign-in has its own chats: nothing here may say that devices are linked. */
  explanation: MessageKey[];
}

export function deviceNotice(
  notice: OnboardingSingleDeviceNotice | null,
  date: (unixSeconds: number) => string,
  now = Date.now() / 1000,
): DeviceNotice {
  switch (notice?.discovery) {
    case "noneFound":
      return { action: "onboarding.continue", finding: { text: "onboarding.device-none" }, explanation: [] };
    case "otherInstallationPossible": {
      // Relays name these dates: a missing one is 0, and one in the future is not shown.
      const dates = notice.otherPackages.map(({ publishedAt }) => publishedAt).filter((at) => at > 0 && at <= now);
      return {
        action: "onboarding.continue-anyway",
        finding: dates.length
          ? { text: "onboarding.device-other-dated", values: { date: date(Math.max(...dates)) } }
          : { text: "onboarding.device-other" },
        explanation: ["onboarding.device-separate", "onboarding.device-new-chats"],
      };
    }
    default:
      return {
        action: "onboarding.continue-anyway",
        finding: notice ? { text: "onboarding.device-unknown" } : null,
        explanation: ["onboarding.device-if-other"],
      };
  }
}

/** Why a step without a form failed. */
export function checkFailures(step: OnboardingStepState, canGoOn: boolean): Line[] {
  const failed =
    step.status === "retryableFailure" || (step.step === "keyPackage" && step.status === "waitingForSigner");
  if (!failed) return [];
  const lines = findingLines(step.findings);
  if (lines.length) return lines;
  return [{ text: canGoOn ? "onboarding.setup-step-failed" : "onboarding.setup-cannot-continue" }];
}

/** Nobody is asked about the people they follow, so this step is only shown when going on without them failed. */
export const followsActions = (actions: OnboardingAction[]): ("retry" | "skip" | "cancelRepair")[] => [
  ...(actions.includes("retry") ? (["retry"] as const) : []),
  ...(actions.includes("continueWithout") ? (["skip"] as const) : []),
  ...(actions.includes("cancelRepair") ? (["cancelRepair"] as const) : []),
];
