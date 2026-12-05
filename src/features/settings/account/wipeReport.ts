// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/WipeReport.swift
// What a finished wipe left behind. The account is gone by then, so this is all there is to show. The back end's `reason` is
// for diagnostics and never shown (docs/accounts.md), so it is not kept.
import type { WipeOutcome } from "../../../backend/backend";

export type WipeStage = "leavingGroups" | "deletingKeyPackages" | "wipingLocalData";

export interface WipeFailure {
  /** The shortened id of what it was about. */
  subject: string | null;
  kind: "cleanup" | "accountRefresh";
}

export interface StageReport {
  stage: WipeStage;
  /** Null for the local data, which is all or nothing. */
  completed: number | null;
  failures: WipeFailure[];
}

export interface WipeReport {
  stages: StageReport[];
  wiped: boolean;
  /** Chats the account's other devices finish taking this one out of. */
  leftToSiblings: number;
  siblingsNotReached: boolean;
}

export const stageHasCleanupIssues = (stage: StageReport) => stage.failures.some(({ kind }) => kind !== "accountRefresh");

export const hasCleanupIssues = (report: WipeReport) =>
  report.siblingsNotReached || report.stages.some(stageHasCleanupIssues);

/** Nothing to tell the user. */
export const isClean = (report: WipeReport) =>
  !report.siblingsNotReached && report.stages.every(({ failures }) => failures.length === 0);

/** Enough of an id to find it in a log. */
export const shortSubject = (hex: string) => (hex.length <= 12 ? hex : `${hex.slice(0, 12)}…`);

const cleanup = (subject: string | null): WipeFailure => ({ subject, kind: "cleanup" });

/** `outcome` is null when there was nothing to tell the network. */
export function wipeReport(outcome: WipeOutcome | null, more: WipeFailure[] = []): WipeReport {
  return {
    wiped: true,
    stages: [
      {
        stage: "leavingGroups",
        completed: outcome?.groupsLeft ?? 0,
        failures: (outcome?.groupLeaveFailures ?? []).map(({ groupIdHex }) => cleanup(shortSubject(groupIdHex))),
      },
      {
        stage: "deletingKeyPackages",
        completed: outcome?.keyPackagesDeleted ?? 0,
        failures: (outcome?.keyPackageFailures ?? []).map(({ eventIdHex }) => cleanup(shortSubject(eventIdHex))),
      },
      {
        stage: "wipingLocalData",
        completed: null,
        failures: [...(outcome && !outcome.localCleanup.completed ? [cleanup(null)] : []), ...more],
      },
    ],
    leftToSiblings: outcome?.groupsLeftToSiblings ?? 0,
    siblingsNotReached: outcome?.siblingsNotReached ?? false,
  };
}

/** After signing out, which keeps the data. */
export function signOutReport(failures: WipeFailure[]): WipeReport {
  return {
    wiped: false,
    stages: [{ stage: "wipingLocalData", completed: null, failures }],
    leftToSiblings: 0,
    siblingsNotReached: false,
  };
}
