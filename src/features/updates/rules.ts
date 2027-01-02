// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/settings/SettingsAppUpdates.kt
// (appUpdateSubtitle) and ui/AppSelfUpdateDialog.kt (which dialog each phase shows). The phases are the back end's
// (docs/updates.md); whether About shows them, the row's button and the band are the core's (`shown`, `rowAction`,
// `band`, core/crates/domain/src/updates/mod.rs).
import type { UpdatePhase, UpdateStatus } from "../../backend/backend";
import type { MessageKey } from "../../i18n";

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

/** The part of a download done, or `null` while the size is unknown (an indeterminate bar). */
export function downloadShare(phase: Extract<UpdatePhase, { type: "downloading" }>): number | null {
  if (phase.total === null || phase.total <= 0) return null;
  return Math.min(1, Math.max(0, phase.downloaded / phase.total));
}
