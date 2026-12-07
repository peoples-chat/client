// SPDX-License-Identifier: AGPL-3.0-only
// The notification extension's Swift (#1092), compiled for this Mac without the Rust library and run against the report
// the Rust wake collector answers (src-tauri/gen/apple/NotificationServiceTests/report.json, kept equal to it by
// `wake::tests::the_extensions_swift_test_decodes_what_the_collector_answers`). The tests themselves are in
// src-tauri/gen/apple/NotificationServiceTests/main.swift, translated from White Noise's coordinator and decorator tests.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const apple = "src-tauri/gen/apple";
const sources = ["WakeReport.swift", "NotificationContentDecorator.swift", "NotificationServiceWakeCoordinator.swift"].map(
  (file) => `${apple}/NotificationService/${file}`,
);

const swiftc = (() => {
  if (process.platform !== "darwin") return undefined;
  try {
    execFileSync("xcrun", ["--find", "swiftc"], { stdio: "ignore" });
    return true;
  } catch {
    return undefined;
  }
})();

// Only a Mac has Swift and UserNotifications; elsewhere the Rust side's test of the report still runs.
describe.runIf(swiftc)("the notification extension's Swift", () => {
  it("delivers each wake once: the report's words, the generic ones, or quietly, as White Noise's extension does", () => {
    const folder = mkdtempSync(join(tmpdir(), "peoples-chat-nse-"));
    try {
      const program = join(folder, "nse-tests");
      const compiled = spawnSync(
        "xcrun",
        ["swiftc", "-swift-version", "5", "-module-name", "NotificationServiceTests", "-o", program, ...sources, `${apple}/NotificationServiceTests/main.swift`],
        { encoding: "utf8" },
      );
      expect(compiled.status, compiled.stderr).toBe(0);
      const run = spawnSync(program, [`${apple}/NotificationServiceTests/report.json`], { encoding: "utf8", timeout: 60_000 });
      expect(run.stdout).toContain("all passed");
      expect(run.status, run.stdout + run.stderr).toBe(0);
      // Every test ran.
      expect(run.stdout.match(/^ok: /gm)).toHaveLength(8);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 240_000);
});
