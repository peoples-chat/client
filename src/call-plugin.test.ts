// SPDX-License-Identifier: AGPL-3.0-only
// What the iOS half of the call plugin (plugins/call) promises about queues: CallKit runs its completions on queues of its
// own, and a main-actor check there traps (#1093). Checked as text, so it runs without Xcode.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const swift = read("plugins/call/ios/Sources/CallPlugin.swift");
const audio = read("plugins/call/ios/Sources/CallAudio.swift");

/** The text of a call from `start` to its closing parenthesis. */
function callAt(text: string, start: number): string {
  let depth = 0;
  for (let i = text.indexOf("(", start); i < text.length; i++) {
    if (text[i] === "(") depth++;
    if (text[i] === ")" && --depth === 0) return text.slice(start, i + 1);
  }
  throw new Error("unbalanced call");
}

/** The body of a Swift function, found by its signature, up to the next declaration at the same indentation. */
function body(text: string, signature: string): string {
  const start = text.indexOf(signature);
  expect(start, signature).toBeGreaterThanOrEqual(0);
  const next = text.slice(start + signature.length).search(/\n {2}(?:nonisolated |private |@objc |\/\/\/|\/\/ MARK)/);
  return next < 0 ? text.slice(start) : text.slice(start, start + signature.length + next);
}

describe("CallCenter's CallKit completions (#1093)", () => {
  const requests = [...swift.matchAll(/(?:controller\.request|provider\.reportNewIncomingCall)\(/g)].map((match) =>
    callAt(swift, match.index),
  );

  it("are the three controller requests and the incoming report", () => {
    expect(requests).toHaveLength(4);
    expect(requests.filter((call) => call.startsWith("controller.request"))).toHaveLength(3);
    const places: [string, string][] = [
      ["func reportOutgoing", "CXTransaction(action: start)"],
      ["func reportAnswered", "CXAnswerCallAction"],
      ["func setMuted", "CXSetMutedCallAction"],
      ["func reportIncoming", "reportNewIncomingCall"],
    ];
    for (const [method, action] of places) {
      expect(body(swift, method)).toContain(action);
    }
  });

  it("each go through onMain, with no trailing closure that would run on CallKit's queue", () => {
    for (const call of requests) {
      expect(call).toMatch(/completion: Self\.onMain \{ error in/);
      // The closure is the argument: nothing follows the call's parenthesis.
      const after = swift.slice(swift.indexOf(call) + call.length);
      expect(after).toMatch(/^\s*\n/);
    }
  });

  it("onMain hands CallKit a non-isolated closure that goes to the main queue before main-actor work", () => {
    const helper = body(swift, "nonisolated static func onMain(");
    expect(helper).toMatch(/_ work: @escaping @MainActor @Sendable \(Error\?\) -> Void/);
    expect(helper).toMatch(/\) -> @Sendable \(Error\?\) -> Void \{/);
    expect(helper).toMatch(/\{ error in DispatchQueue\.main\.async \{ MainActor\.assumeIsolated \{ work\(error\) \} \} \}/);
  });

  it("checks the main actor only where the queue is main", () => {
    // The provider's delegate runs on main (queue nil); CallAudio's observer and the plugin's onMain are on .main.
    expect(swift).toContain("provider.setDelegate(self, queue: nil)");
    expect(audio).toMatch(/forName: AVAudioSession\.routeChangeNotification, object: nil, queue: \.main\s*\) \{ \[weak self\] _ in\s*MainActor\.assumeIsolated/);
    const holders = swift
      .split(/\n(?= {2}[^\s)])/)
      .filter((part) => part.includes("MainActor.assumeIsolated"))
      .map((part) => part.trim().split("\n")[0]);
    expect(holders).toEqual([
      "nonisolated static func onMain(",
      "nonisolated func providerDidReset(_ provider: CXProvider) {",
      "nonisolated func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {",
      "nonisolated func provider(_ provider: CXProvider, perform action: CXEndCallAction) {",
      "nonisolated func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {",
      "nonisolated func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {",
      "nonisolated func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {",
      // The simulator's self-test, from load(webview:), which Tauri calls on the main thread.
      "#if targetEnvironment(simulator)",
      "private func onMain(_ invoke: Invoke, _ work: @escaping @MainActor (CallCenter) -> Void) {",
    ]);
    expect(swift).toMatch(/#if targetEnvironment\(simulator\)\n(?:(?!#endif)[\s\S])*@objc override func load\(webview: WKWebView\)/);
    expect(body(swift, "private func onMain(_ invoke")).toMatch(/DispatchQueue\.main\.async \{\s*MainActor\.assumeIsolated/);
  });
});

describe("the other iOS plugins", () => {
  it("check the main actor only on main: the phone plugin's load, which Tauri calls on the main thread", () => {
    const found: string[] = [];
    for (const plugin of readdirSync("plugins")) {
      const sources = join("plugins", plugin, "ios", "Sources");
      let files: string[];
      try {
        files = readdirSync(sources, { recursive: true }) as string[];
      } catch {
        continue;
      }
      for (const file of files.filter((name) => name.endsWith(".swift"))) {
        const path = join(sources, file);
        if (plugin === "call") continue;
        for (const line of read(path).split("\n")) if (line.includes("assumeIsolated")) found.push(`${path}: ${line.trim()}`);
      }
    }
    expect(found).toEqual(["plugins/phone/ios/Sources/PhonePlugin.swift: MainActor.assumeIsolated { cover.observe(webview) }"]);
  });
});
