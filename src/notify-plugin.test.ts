// SPDX-License-Identifier: AGPL-3.0-only
// What the halves of the notify plugin (plugins/notify) promise about the app icon's badge. Checked as text, so it runs
// without Xcode and Gradle. The rules of when a count is written are tested in src-tauri/src/plugins/notify/badge.rs.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const swift = read("plugins/notify/ios/Sources/NotifyPlugin.swift");
const kotlin = read("plugins/notify/android/src/main/java/chat/peoples/notify/NotifyPlugin.kt");
const rust = read("plugins/notify/src/lib.rs");
const backEnd = read("src-tauri/src/plugins/notify/mod.rs");

/** The body of a Swift method, to the next one. */
function method(name: string): string {
  const start = swift.indexOf(`@objc func ${name}(`);
  return start < 0 ? "" : swift.slice(start, swift.indexOf("\n  @objc func ", start + 1));
}

describe("the app icon's badge", () => {
  const setBadge = method("setBadgeCount");

  it("is set on iOS through the notification center, never below zero", () => {
    expect(setBadge).toContain("max(try invoke.parseArgs(BadgeArgs.self).count, 0)");
    expect(setBadge).toContain("UNUserNotificationCenter.current().setBadgeCount(count)");
    expect(swift).toMatch(/struct BadgeArgs: Decodable \{\s+let count: Int\s+\}/);
  });

  it("is written one at a time, the next after the system took the one before", () => {
    // On the plugin's serial queue, which waits for the system's answer.
    expect(setBadge).toMatch(/queue\.async \{[\s\S]*taken\.wait\(\)[\s\S]*invoke\.resolve\(\)/);
    expect(setBadge).toMatch(/setBadgeCount\(count\) \{ _ in taken\.signal\(\) \}/);
    expect(swift).toMatch(/private let queue = DispatchQueue\(label: "chat\.peoples\.notify\.center", qos: \.userInitiated\)/);
  });

  it("is no error when the system refuses it", () => {
    expect(setBadge).not.toContain("invoke.reject");
  });

  it("is asked of iOS only: Android's launcher marks the icon by the app's notifications", () => {
    expect(rust).toMatch(/#\[cfg\(target_os = "ios"\)\]\s+\{[\s\S]*self\.call\("setBadgeCount", Badge \{ count \}\)\.await/);
    expect(rust).toMatch(/#\[cfg\(not\(target_os = "ios"\)\)\]\s+\{\s+let _ = count;\s+Ok\(\(\)\)/);
    expect(kotlin).not.toContain("setBadgeCount");
  });

  it("is followed from the launch on a phone", () => {
    expect(backEnd).toMatch(/if cfg!\(desktop\) \{\s+return;\s+\}[\s\S]*spawn\(badge::follow\(app\.clone\(\)\)\)/);
  });
});
