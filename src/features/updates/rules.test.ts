// SPDX-License-Identifier: AGPL-3.0-only
// What About and the dialog say in each phase of the updater (rules.ts). After whitenoise-android:
// SettingsAppUpdateActionTest.
import { describe, expect, it } from "vitest";
import type { UpdatePhase, UpdateStatus } from "../../backend/backend";
import { downloadShare, rowSubtitle } from "./rules";

const status = (phase: UpdatePhase, lastCheckedAt: number | null = null): UpdateStatus => ({
  phase,
  currentVersion: "0.1.0",
  automaticChecks: true,
  lastCheckedAt,
  // The core's: core/crates/domain/src/updates/tests.rs.
  shown: true,
  rowAction: null,
  band: null,
});

describe("the updates' rules", () => {
  it("the row says Check for updates before any answer, Up to date after one, then a failed check or a version", () => {
    expect(rowSubtitle(status({ type: "idle" }))).toEqual({ key: "updates.check-for-updates" });
    expect(rowSubtitle(status({ type: "idle" }, 1_700_000_000))).toEqual({ key: "updates.up-to-date" });
    expect(rowSubtitle(status({ type: "failed", stage: "check", version: null }, 1))).toEqual({ key: "updates.check-failed" });
    expect(rowSubtitle(status({ type: "available", version: "0.2.0", notes: null }))).toEqual({
      key: "updates.row-available",
      version: "0.2.0",
    });
    expect(rowSubtitle(status({ type: "failed", stage: "download", version: "0.2.0" }))).toEqual({ key: "updates.error-title" });
  });

  it("a download's share is unknown without a total, and stays between 0 and 1", () => {
    expect(downloadShare({ type: "downloading", version: "1", downloaded: 5, total: null })).toBeNull();
    expect(downloadShare({ type: "downloading", version: "1", downloaded: 5, total: 0 })).toBeNull();
    expect(downloadShare({ type: "downloading", version: "1", downloaded: 25, total: 100 })).toBe(0.25);
    expect(downloadShare({ type: "downloading", version: "1", downloaded: 120, total: 100 })).toBe(1);
  });
});
