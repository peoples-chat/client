// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/settings/SettingsAppUpdates.kt
// (appUpdateSubtitle, runSettingsAppUpdateAction), ui/updates/AppUpdateUi.kt (showAppUpdateEntry) and
// ui/AppSelfUpdateDialog.kt (which dialog each phase shows). The phases are the back end's (docs/updates.md).
import type { UpdatePhase, UpdateStatus } from "../../backend/backend";
import type { MessageKey } from "../../i18n";

/** Whether About shows the updates at all: a build its store updates has none, as White Noise's store builds. */
export const hasUpdater = (status: UpdateStatus | null): status is UpdateStatus =>
  status !== null && !(status.phase.type === "off" && status.phase.reason === "notInBuild");

/** The line under "App updates", in appUpdateSubtitle's order: a failed check, nothing known, up to date, a version. */
export function rowSubtitle(status: UpdateStatus): { key: MessageKey; version?: string } {
  const { phase } = status;
  switch (phase.type) {
    case "off":
      return { key: `updates.off-${phase.reason}` };
    case "checking":
      return { key: "updates.checking" };
    case "failed":
      if (phase.stage === "check" || phase.version === null) return { key: "updates.check-failed" };
      return { key: "updates.error-title" };
    case "available":
      return { key: "updates.row-available", version: phase.version };
    case "downloading":
      return { key: "updates.row-downloading", version: phase.version };
    case "ready":
      return { key: "updates.row-ready", version: phase.version };
    case "idle":
      return { key: status.lastCheckedAt === null ? "updates.check-for-updates" : "updates.up-to-date" };
  }
}

/**
 * The button beside it. As runSettingsAppUpdateAction: without an update, or after a failed check, it checks; with one it
 * leads to the download, which the user agrees to in the dialog; a downloaded one restarts.
 */
export type RowAction = "check" | "download" | "show" | "restart" | null;

export function rowAction(phase: UpdatePhase): RowAction {
  switch (phase.type) {
    case "off":
      return null;
    case "idle":
    case "checking":
      return "check";
    case "failed":
      return phase.stage === "check" || phase.version === null ? "check" : "download";
    case "available":
      return "download";
    case "downloading":
      return "show";
    case "ready":
      return "restart";
  }
}

/**
 * The band at the top, on every screen, while there is something to do: White Noise's update entry shows whenever a
 * newer version is there (showAppUpdateEntry), and "Restart now" once it is downloaded (docs/updates-plan.md 10.3).
 */
export type Band = "available" | "downloading" | "ready" | "failed" | null;

export function bandOf(phase: UpdatePhase): Band {
  switch (phase.type) {
    case "available":
    case "downloading":
    case "ready":
      return phase.type;
    case "failed":
      // A failed check is told in About only; a download or install that failed still has its update.
      return phase.stage !== "check" && phase.version !== null ? "failed" : null;
    default:
      return null;
  }
}

/** The part of a download done, or `null` while the size is unknown (an indeterminate bar). */
export function downloadShare(phase: Extract<UpdatePhase, { type: "downloading" }>): number | null {
  if (phase.total === null || phase.total <= 0) return null;
  return Math.min(1, Math.max(0, phase.downloaded / phase.total));
}
