// SPDX-License-Identifier: AGPL-3.0-only
// docs/push-plan.md (#1087) is a plan, not code: this checks that it keeps the parts the task asks for, that its sources
// are pinned to commits, and that the cards it proposes are the ones its table describes.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const plan = readFileSync("docs/push-plan.md", "utf8");
const headings = plan.split("\n").filter((line) => line.startsWith("## "));
const section = (heading: string) => {
  const start = plan.indexOf(`\n${heading}\n`);
  expect(start, heading).toBeGreaterThan(-1);
  const end = plan.indexOf("\n## ", start + 1);
  return plan.slice(start, end === -1 ? undefined : end);
};
// The cells of each numbered row of a table: [number, …]. A cell that is not there reads as empty.
const rows = (text: string) =>
  text
    .split("\n")
    .filter((line) => /^\| \d+ \|/.test(line))
    .map((line) => {
      const cells = line.split("|").slice(1).map((cell) => cell.trim());
      return (index: number) => cells[index] ?? "";
    });

describe("the push plan", () => {
  it("has the five parts, in order, and the cards at the end", () => {
    expect(headings).toEqual([
      "## Sources",
      "## 1. How White Noise does it",
      "## 2. What we have, and what differs",
      "## 3. Running Transponder ourselves",
      "## 4. The cards",
      "## 5. What Brian must provide",
      "## Proposed cards",
    ]);
  });

  it("covers each platform, the server and calls in part 1", () => {
    const part = section("## 1. How White Noise does it");
    for (const heading of ["### The protocol (both platforms)", "### iPhone", "### Android", "### The server: Transponder", "### Calls: White Noise has none"]) {
      expect(part).toContain(`\n${heading}\n`);
    }
    for (const word of ["upsertPushRegistration", "NotificationServiceExtension", "MarmotFirebaseMessagingService", "mutable_alert", "CallKit", "ConnectionService"]) {
      expect(plan).toContain(word);
    }
  });

  it("pins every source repository to a full commit", () => {
    const sources = section("## Sources");
    for (const repository of ["whitenoise-ios", "whitenoise-android", "transponder", "mdk", "marmot"]) {
      expect(sources).toMatch(new RegExp(`\\| \`${repository}\`[^|]*\\| \`[0-9a-f]{40}\` \\|`));
    }
  });

  it("cites its sources by file and line", () => {
    for (const prefix of ["ios", "android", "transponder", "mdk", "marmot"]) {
      expect(plan, prefix).toMatch(new RegExp(`${prefix}: [\\w./-]+\\.(swift|kt|rs|md|toml|xml|kts|xcconfig|entitlements):\\d+`));
    }
  });

  it("names files of this repository that exist", () => {
    // Paths under docs/ and src/ alone could be another repository's: those of ours are links, checked below.
    const named = [...plan.matchAll(/`((?:src-tauri|plugins|scripts|src\/features)\/[\w./-]+\.\w+)(?::[\d-]+)?`/g)].map((match) => match[1] ?? "");
    expect(named.length).toBeGreaterThan(10);
    expect(named.filter((path) => !existsSync(path))).toEqual([]);
    const linked = [...plan.matchAll(/\]\(([\w-]+\.md)(?:#[\w-]+)?\)/g)].map((match) => `docs/${match[1] ?? ""}`);
    expect(linked.filter((path) => !existsSync(path))).toEqual([]);
  });

  it("says what running the server needs, what it costs and what else was weighed", () => {
    const part = section("## 3. Running Transponder ourselves");
    for (const word of ["A host", "Its Nostr key", "APNs", "FCM", "Relays", "**The smallest setup**", "**Cost.**", "no outside services", "UnifiedPush"]) {
      expect(part).toContain(word);
    }
  });

  it("gives every card a size of S or M and a proof", () => {
    const cards = rows(section("## 4. The cards"));
    expect(cards.map((cell) => Number(cell(0)))).toEqual(cards.map((_, index) => index + 1));
    for (const cell of cards) {
      expect(cell(2), cell(1)).toMatch(/^[SM]$/);
      expect(cell(4).length, cell(1)).toBeGreaterThan(40);
    }
    expect(cards.filter((cell) => /Lab|lab|host/.test(cell(4))).length).toBeGreaterThanOrEqual(7);
  });

  it("lists the same cards at the end, ready to create", () => {
    const table = rows(section("## 4. The cards"));
    const list = section("## Proposed cards").split("\n").filter((line) => /^\d+\. \*\*/.test(line));
    expect(list.length).toBe(table.length);
    for (const line of list) {
      expect(line).toMatch(/\*\* (mobile|infra|frontend|core|foreman), [SM][.;]/);
    }
  });

  it("tells Brian what to provide and where each thing goes", () => {
    const items = rows(section("## 5. What Brian must provide"));
    expect(items.length).toBeGreaterThanOrEqual(7);
    for (const cell of items) {
      expect(cell(2).length, cell(1)).toBeGreaterThan(10);
    }
    const part = section("## 5. What Brian must provide");
    for (const word of ["Apple Developer Program", "APNs auth key", "Firebase project", "A host", "Nothing below was created by this card"]) {
      expect(part).toContain(word);
    }
  });
});
