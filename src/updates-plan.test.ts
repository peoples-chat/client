// SPDX-License-Identifier: AGPL-3.0-only
// docs/updates-plan.md (#1097) is research, not code: this checks that it covers every channel the task names with each
// question it asks, that its sources are pinned and cited, and that it ends with the recommendation, Brian's questions
// and the cards.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const plan = readFileSync("docs/updates-plan.md", "utf8");
const headings = plan.split("\n").filter((line) => line.startsWith("## "));
const section = (heading: string) => {
  const start = plan.indexOf(`\n${heading}\n`);
  expect(start, heading).toBeGreaterThan(-1);
  const end = plan.indexOf("\n## ", start + 1);
  return plan.slice(start, end === -1 ? undefined : end);
};
// The part under a ### heading, up to the next ### or ## heading.
const subsection = (heading: string) => {
  const start = plan.indexOf(`\n${heading}\n`);
  expect(start, heading).toBeGreaterThan(-1);
  const rest = plan.slice(start + heading.length + 2);
  const end = rest.search(/\n##+ /);
  return end === -1 ? rest : rest.slice(0, end);
};
// The cells of each numbered row of a table: [number, …].
const rows = (text: string) =>
  text
    .split("\n")
    .filter((line) => /^\| \d+ \|/.test(line))
    .map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()));

describe("the updates plan", () => {
  it("has its parts in order and ends with the recommendation, the questions and the cards", () => {
    expect(headings).toEqual([
      "## Sources",
      "## 1. Where we are today",
      "## 2. iOS: TestFlight and the App Store",
      "## 3. Android: Google Play",
      "## 4. macOS",
      "## 5. Windows and Linux",
      "## 6. Tauri's updater plugin, `tauri-plugin-updater`",
      "## 7. Privacy",
      "## 8. Old versions that can no longer talk to new ones",
      "## 9. Keys and accounts",
      "## 10. Recommended strategy",
      "## 11. Questions for Brian",
      "## 12. Implementation cards, in order",
    ]);
  });

  it("gives every channel the store's part, the app's part and its prerequisites", () => {
    const channels = [
      section("## 2. iOS: TestFlight and the App Store"),
      section("## 3. Android: Google Play"),
      subsection("### 4.1 The Mac App Store"),
      subsection("### 4.2 The direct `.dmg` from GitHub Releases"),
      subsection("### 5.1 Windows: the installer from GitHub Releases"),
      subsection("### 5.2 Linux: AppImage"),
      subsection("### 5.3 Linux: `.deb` (and `.rpm`, which we also build)"),
    ];
    for (const part of channels) {
      expect(part).toContain("**The store's part.**");
      expect(part).toContain("**The app's part");
    }
    for (const part of [channels[0], channels[1], channels[3], channels[4], channels[5]]) {
      expect(part).toMatch(/\*\*Prerequisites[.:]/);
    }
  });

  it("answers each question the task asks", () => {
    // Android in-app updates, both flows.
    expect(section("## 3. Android: Google Play")).toMatch(/flexible[\s\S]*immediate/);
    // iOS: what a "newer version" notice would query.
    expect(section("## 2. iOS: TestFlight and the App Store")).toContain("itunes.apple.com/lookup");
    // The updater: manifest, key, endpoints, latest.json, tauri-action, formats per OS.
    const updater = section("## 6. Tauri's updater plugin, `tauri-plugin-updater`");
    for (const word of ["minisign", "pubkey", "TAURI_SIGNING_PRIVATE_KEY", "endpoints", "latest.json", "tauri-action", ".app.tar.gz", "NSIS", ".AppImage", ".deb", "requireSignedVersion"]) {
      expect(updater).toContain(word);
    }
    // Left out of the Mac App Store build, and how.
    const appStore = subsection("### 4.1 The Mac App Store");
    for (const word of ["forbidden", "Cargo feature", "--features updater", "build-macos-appstore"]) {
      expect(appStore).toContain(word);
    }
    // Signing prerequisites.
    expect(subsection("### 4.2 The direct `.dmg` from GitHub Releases")).toMatch(/Developer ID[\s\S]*notari[sz]ation[\s\S]*damaged/);
    expect(subsection("### 5.1 Windows: the installer from GitHub Releases")).toContain("SmartScreen");
    // Old versions: groups, call signalling, a minimum version, without an outside service, and GitHub.
    const old = section("## 8. Old versions that can no longer talk to new ones");
    for (const word of ["required_capabilities", "call", "minimum supported version", "without an outside service", "Does a GitHub Releases check count as an outside service?"]) {
      expect(old).toContain(word);
    }
    // Privacy: what a check reveals, switching it off, and what Signal, Element and White Noise do.
    const privacy = section("## 7. Privacy");
    for (const word of ["IP address", "switched off", "Signal", "Element", "White Noise"]) {
      expect(privacy).toContain(word);
    }
    // Keys: who holds them and the cost of each.
    const keys = section("## 9. Keys and accounts");
    expect(keys).toContain("Brian holds every key and account");
    expect(keys).toContain("Cost");
    for (const word of ["Tauri updater key", "Developer ID", "Windows code signing", "Release-announcement Nostr key"]) {
      expect(keys).toContain(word);
    }
  });

  it("pins every White Noise and spec repository to a full commit", () => {
    const sources = section("## Sources");
    for (const repository of ["whitenoise-android", "whitenoise-linux", "whitenoise-ios", "whitenoise-mac", "marmot"]) {
      expect(sources).toMatch(new RegExp(`\\| \`${repository}\`[^|]*\\| \`[0-9a-f]{40}\` \\|`));
    }
  });

  it("cites its sources by file and line", () => {
    for (const prefix of ["android", "linux", "marmot", "ours"]) {
      expect(plan, prefix).toMatch(new RegExp(`${prefix}: [\\w./…-]+\\.(kt|kts|odin|c|md|rs|yml|json|toml):\\d+`));
    }
  });

  it("names files of this repository that exist", () => {
    const named = [...plan.matchAll(/`ours: ((?:src-tauri|src|docs|scripts|\.github)\/[\w./-]+\.\w+)(?::[\d-]+)?`/g)].map((match) => match[1] ?? "");
    expect(named.length).toBeGreaterThan(8);
    expect(named.filter((path) => !existsSync(path))).toEqual([]);
  });

  it("ends with one recommendation, numbered questions for Brian, and cards of size S or M", () => {
    expect(section("## 10. Recommended strategy").split("\n").filter((line) => /^\d+\. \*\*/.test(line)).length).toBeGreaterThanOrEqual(4);
    const questions = section("## 11. Questions for Brian").split("\n").filter((line) => /^\d+\. \*\*/.test(line));
    expect(questions.map((line) => Number(line.split(".")[0]))).toEqual(questions.map((_, index) => index + 1));
    expect(questions.length).toBeGreaterThanOrEqual(5);
    const cards = rows(section("## 12. Implementation cards, in order"));
    expect(cards.map((cell) => Number(cell[0]))).toEqual(cards.map((_, index) => index + 1));
    expect(cards.length).toBeGreaterThanOrEqual(5);
    for (const cell of cards) {
      expect(cell[2], cell[1]).toMatch(/^[SM]$/);
    }
  });
});
