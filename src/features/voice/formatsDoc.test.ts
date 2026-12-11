// SPDX-License-Identifier: AGPL-3.0-only
// #420: docs/voice-formats.md has a row for each of the five platforms, and every platform that failed has a build card.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const doc = readFileSync(join(__dirname, "..", "..", "..", "docs", "voice-formats.md"), "utf8");

/** The rows of the table under "## The table", by their first cell. */
function rows() {
  const section = doc.split(/^## /m).find((part) => part.startsWith("The table")) ?? "";
  const lines = section.split("\n").filter((line) => line.startsWith("|"));
  const header = lines[0]?.split("|").slice(1, -1).map((cell) => cell.trim()) ?? [];
  return lines.slice(2).map((line) => {
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    return Object.fromEntries(header.map((name, index) => [name, cells[index] ?? ""]));
  });
}

/** GitHub's anchor for a heading. */
const anchor = (heading: string) => heading.toLowerCase().replace(/[^a-z0-9 -]/g, "").replaceAll(" ", "-");
const cards = [...doc.matchAll(/^### (.+)$/gm)].map((match) => anchor(match[1] ?? ""));

describe("docs/voice-formats.md", () => {
  it("has a row for each of the five platforms", () => {
    expect(rows().map((row) => row.Platform)).toEqual(["iPhone", "Android", "Mac", "Windows", "Linux"]);
  });

  it("says for each platform what it records and how that is known", () => {
    for (const row of rows()) {
      expect(row.Records, row.Platform).toMatch(/AAC|Opus|WAV|not measured/);
      expect(row["How we know"], row.Platform).not.toBe("");
      expect(row.Result, row.Platform).toMatch(/^(passes|fails|not measured)\b/);
    }
  });

  it("has a build card for each platform that failed, and opens none for one that passed", () => {
    for (const row of rows()) {
      const linked = [...(row["Build card"] ?? "").matchAll(/\(#([a-z0-9-]+)\)/g)].map((match) => match[1]);
      for (const card of linked) expect(cards, `${row.Platform}: ${card}`).toContain(card);
      if (row.Result?.startsWith("fails")) {
        expect(row["Build card"], row.Platform).toMatch(/^open/);
        expect(linked.length, row.Platform).toBeGreaterThan(0);
      }
      if (row.Result?.startsWith("passes")) expect(row["Build card"], row.Platform).toBe("none");
      if (row.Result?.startsWith("not measured")) expect(row["Build card"], row.Platform).toMatch(/^drafted/);
    }
  });
});
