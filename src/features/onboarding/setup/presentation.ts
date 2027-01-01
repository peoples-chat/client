// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupPresentation.swift,
// AccountSetupWayForward.swift, AccountSetupDeviceNoticePresentation.swift, AccountSetupCheckPresentation.swift and
// whitenoise-mac/whitenoise-mac/Features/Onboarding/AccountSetupGuide.swift
// What the checklist and the steps without a form of their own say about a snapshot. Nothing here is kept.
import type {
  CheckState,
  FindingLine,
  OnboardingAction,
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

export const checkText: Record<CheckState, MessageKey> = {
  pending: "onboarding.check-pending",
  checking: "onboarding.check-checking",
  passed: "onboarding.check-passed",
  skipped: "onboarding.check-skipped",
  optionalReview: "onboarding.check-optional",
  requiredFix: "onboarding.check-fix",
  acknowledgment: "onboarding.check-acknowledge",
};

export const stepOf = (snapshot: OnboardingSnapshot, step: OnboardingStep): OnboardingStepState | undefined =>
  snapshot.steps.find((it) => it.step === step);

/** The notice about this device has no row where it is acknowledged without a screen, unless that failed. */
export function visibleSteps(
  steps: OnboardingStepState[],
  linksDevices: boolean,
  review: OnboardingStep | null,
): OnboardingStepState[] {
  return linksDevices ? steps.filter(({ step }) => step !== "singleDevice" || review === "singleDevice") : steps;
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
  if (state.needsCheckAgain) return { title: "onboarding.setup-unfinished", text: "onboarding.setup-unfinished-text" };
  if (state.review) return { title: "onboarding.setup-more", text: "onboarding.setup-more-text" };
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
  // The core leaves out a relay that answered.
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

export const findingLines = (lines: FindingLine[]): Line[] =>
  lines.flatMap(({ issue, address }): Line[] => {
    const text = issueText[issue];
    if (!text) return [];
    return [address ? { text, address } : { text }];
  });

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
): DeviceNotice {
  switch (notice?.discovery) {
    case "noneFound":
      return { action: "onboarding.continue", finding: { text: "onboarding.device-none" }, explanation: [] };
    case "otherInstallationPossible": {
      const at = notice.otherPublishedAt;
      return {
        action: "onboarding.continue-anyway",
        finding:
          at === null
            ? { text: "onboarding.device-other" }
            : { text: "onboarding.device-other-dated", values: { date: date(at) } },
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
  if (!step.failed) return [];
  const lines = findingLines(step.lines);
  if (lines.length) return lines;
  return [{ text: canGoOn ? "onboarding.setup-step-failed" : "onboarding.setup-cannot-continue" }];
}

/** Nobody is asked about the people they follow, so this step is only shown when going on without them failed. */
export const followsActions = (actions: OnboardingAction[]): ("retry" | "skip" | "cancelRepair")[] => [
  ...(actions.includes("retry") ? (["retry"] as const) : []),
  ...(actions.includes("continueWithout") ? (["skip"] as const) : []),
  ...(actions.includes("cancelRepair") ? (["cancelRepair"] as const) : []),
];
