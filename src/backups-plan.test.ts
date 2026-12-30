// SPDX-License-Identifier: AGPL-3.0-only
// docs/backups-plan.md (#406, UI spec E2) is a plan, not code: this checks that it keeps the parts the card asks for,
// answers each point the card makes, pins and cites its sources, and proposes the cards its table describes.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const plan = readFileSync("docs/backups-plan.md", "utf8");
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

describe("the backups plan", () => {
  it("has the parts of the push plan: White Noise, the back end, the screens, the cards, Brian's decisions", () => {
    expect(headings).toEqual([
      "## Sources",
      "## 1. How White Noise does it",
      "## 2. What we have, and what the back end needs",
      "## 3. The screens",
      "## 4. The cards",
      "## 5. What Brian must decide",
      "## Proposed cards",
    ]);
    for (const heading of ["### What MDK does (all platforms)", "### Android", "### iPhone and the computers: none"]) {
      expect(section("## 1. How White Noise does it")).toContain(`\n${heading}\n`);
    }
  });

  it("names MDK's backup calls and the refusal of an account without a device group", () => {
    for (const call of ["begin_recovery_words", "confirm_recovery_words", "run_due_backup_pass", "begin_backup_restore", "set_runtime_backup_background_conditions", "backup_history_availability"]) {
      expect(plan, call).toContain(call);
    }
    expect(plan).toContain("roster_unsupported");
    // The condition the review saw as a blocker is met: the runtime has device groups on.
    expect(readFileSync("core/crates/marmot/src/runtime/config.rs", "utf8")).toContain("assert!(config.device_groups);");
  });

  it("answers who keeps the backups (#328) and how a closed phone runs once a day", () => {
    expect(plan).toContain("#328");
    expect(plan).toContain("new_group_media_endpoints");
    const deployment = readFileSync("core/crates/marmot/src/runtime/deployment.rs", "utf8");
    for (const server of ["blossom.divine.video", "blossom.ditto.pub"]) {
      expect(deployment).toContain(server);
      expect(plan).toContain(server);
    }
    for (const word of ["WorkManager", "every 12 hours", "BGProcessingTask", "charging"]) {
      expect(plan, word).toContain(word);
    }
  });

  it("follows White Noise's words: shown once, two typed back, and the count from MDK", () => {
    expect(plan).toContain("12 words");
    expect(plan).toContain("**two** words");
    expect(plan).toContain("Shown once");
    expect(plan).toContain("24 words");
    expect(plan).toContain("never write \"12\" into code or copy");
    expect(plan).toContain("U36");
  });

  it("pins every source repository to a full commit", () => {
    const sources = section("## Sources");
    for (const repository of ["whitenoise-android", "whitenoise-ios", "mdk", "marmot"]) {
      expect(sources).toMatch(new RegExp(`\\| \`${repository}\`[^|]*\\| \`[0-9a-f]{40}\` \\|`));
    }
    expect(sources).toContain("6ef5a3480b93e1f7ba7ab2f12b997b6ce535b91b");
    expect(readFileSync("src-tauri/Cargo.lock", "utf8")).toContain("tag=v0.24.0#17ed88612429cab69d16886fd2660a4572bbfd75");
  });

  it("cites its sources by file and line", () => {
    for (const prefix of ["android", "ios", "mdk", "mdk-next", "marmot", "design"]) {
      expect(plan, prefix).toMatch(new RegExp(`${prefix}: [\\w./-]+\\.(swift|kt|rs|md|xml|plist):\\d+`));
    }
  });

  it("names files of this repository that exist", () => {
    const named = [...plan.matchAll(/`((?:src-tauri|core|plugins|scripts|src\/features)\/[\w./-]+\.\w+)(?::[\d-]+)?`/g)].map((match) => match[1] ?? "");
    expect(named.length).toBeGreaterThan(5);
    expect(named.filter((path) => !existsSync(path))).toEqual([]);
    const linked = [...plan.matchAll(/\]\(([\w-]+\.md)(?:#[\w-]+)?\)/g)].map((match) => `docs/${match[1] ?? ""}`);
    expect(linked.length).toBeGreaterThan(3);
    expect(linked.filter((path) => !existsSync(path))).toEqual([]);
  });

  it("gives every card a size of S or M and a proof", () => {
    const cards = rows(section("## 4. The cards"));
    expect(cards.length).toBeGreaterThanOrEqual(6);
    expect(cards.map((cell) => Number(cell(0)))).toEqual(cards.map((_, index) => index + 1));
    for (const cell of cards) {
      expect(cell(2), cell(1)).toMatch(/^[SM]$/);
      expect(cell(4).length, cell(1)).toBeGreaterThan(40);
    }
  });

  it("lists the same cards at the end, with areas and sizes", () => {
    const table = rows(section("## 4. The cards"));
    const list = section("## Proposed cards").split("\n").filter((line) => /^\d+\. \*\*/.test(line));
    expect(list.length).toBe(table.length);
    list.forEach((line, index) => {
      expect(line).toMatch(/\*\* (mobile|infra|frontend|core|foreman), [SM][.;]/);
      expect(line.match(/, ([SM])[.;]/)?.[1], line).toBe(table[index]?.(2));
    });
  });

  it("asks Brian what only he can decide, starting with whether backups are in", () => {
    const decisions = rows(section("## 5. What Brian must decide"));
    expect(decisions.length).toBeGreaterThanOrEqual(4);
    for (const cell of decisions) {
      expect(cell(2).length, cell(1)).toBeGreaterThan(10);
    }
    expect(decisions[0]?.(1)).toContain("Are backups in?");
  });

  it("leaves backups under later in scope.md until Brian moves them", () => {
    expect(readFileSync("docs/scope.md", "utf8")).toContain("- From White Noise: backups,");
  });
});
