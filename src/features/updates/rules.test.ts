// SPDX-License-Identifier: AGPL-3.0-only
// What About, the band and the dialog show in each phase of the updater (rules.ts). After whitenoise-android:
// SettingsAppUpdateActionTest and AppUpdateEntryTest.
import { describe, expect, it } from "vitest";
import type { UpdatePhase, UpdateStatus } from "../../backend/backend";
import { bandOf, downloadShare, hasUpdater, rowAction, rowSubtitle } from "./rules";

const status = (phase: UpdatePhase, lastCheckedAt: number | null = null): UpdateStatus => ({
  phase,
  currentVersion: "0.1.0",
  automaticChecks: true,
  lastCheckedAt,
});

describe("the updates' rules", () => {
  it("a store's build has no updater to show; every other reason is shown", () => {
    expect(hasUpdater(null)).toBe(false);
    expect(hasUpdater(status({ type: "off", reason: "notInBuild" }))).toBe(false);
    for (const reason of ["noKey", "packageManaged", "proxy"] as const) {
      expect(hasUpdater(status({ type: "off", reason }))).toBe(true);
    }
    expect(hasUpdater(status({ type: "idle" }))).toBe(true);
  });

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

  it("the button checks without an update or after a failed check, else leads on, as runSettingsAppUpdateAction", () => {
    expect(rowAction({ type: "idle" })).toBe("check");
    expect(rowAction({ type: "checking" })).toBe("check");
    expect(rowAction({ type: "failed", stage: "check", version: null })).toBe("check");
    expect(rowAction({ type: "available", version: "0.2.0", notes: null })).toBe("download");
    expect(rowAction({ type: "failed", stage: "install", version: "0.2.0" })).toBe("download");
    expect(rowAction({ type: "downloading", version: "0.2.0", downloaded: 1, total: null })).toBe("show");
    expect(rowAction({ type: "ready", version: "0.2.0" })).toBe("restart");
    expect(rowAction({ type: "off", reason: "proxy" })).toBeNull();
  });

  it("the band is there while an update is, and not for a failed check", () => {
    expect(bandOf({ type: "idle" })).toBeNull();
    expect(bandOf({ type: "checking" })).toBeNull();
    expect(bandOf({ type: "off", reason: "proxy" })).toBeNull();
    expect(bandOf({ type: "failed", stage: "check", version: null })).toBeNull();
    expect(bandOf({ type: "available", version: "0.2.0", notes: null })).toBe("available");
    expect(bandOf({ type: "downloading", version: "0.2.0", downloaded: 0, total: null })).toBe("downloading");
    expect(bandOf({ type: "ready", version: "0.2.0" })).toBe("ready");
    expect(bandOf({ type: "failed", stage: "download", version: "0.2.0" })).toBe("failed");
  });

  it("a download's share is unknown without a total, and stays between 0 and 1", () => {
    expect(downloadShare({ type: "downloading", version: "1", downloaded: 5, total: null })).toBeNull();
    expect(downloadShare({ type: "downloading", version: "1", downloaded: 5, total: 0 })).toBeNull();
    expect(downloadShare({ type: "downloading", version: "1", downloaded: 25, total: 100 })).toBe(0.25);
    expect(downloadShare({ type: "downloading", version: "1", downloaded: 120, total: 100 })).toBe(1);
  });
});
