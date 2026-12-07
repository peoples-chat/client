// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: checks the bookkeeping of #1064 (design audit 2026-12-06, calls and radio, P1).
// docs/ui-decisions.md records every departure from the design. docs/plan.md is generated from the factory's
// board and rewritten as cards change, so it is not asserted here.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const decisions = readFileSync("docs/ui-decisions.md", "utf8");

/** The body of item `n` of ui-decisions.md, up to the next item or section. */
function item(n: number): string {
  const start = decisions.indexOf(`\n### ${n}. `);
  expect(start, `item ${n}`).toBeGreaterThan(-1);
  const rest = decisions.slice(start + 1);
  const end = rest.slice(1).search(/\n(### |## )/);
  return end === -1 ? rest : rest.slice(0, end + 1);
}

describe("docs/ui-decisions.md (#1064)", () => {
  it("no longer says the app has no calls or radio", () => {
    expect(decisions).not.toMatch(/the app has no calls/i);
    expect(item(1)).not.toMatch(/Calls shows an empty state/);
    expect(item(11)).not.toMatch(/none of these: calls/);
    expect(item(11)).toMatch(/\*\*Calls\*\*/);
    expect(item(11)).toMatch(/\*\*Radio\*\*/);
  });

  it.each([
    [119, /call link/i],
    [120, /Switch camera/],
    [121, /tones/i],
    [122, /pill/],
    [123, /inside a chat/],
    [124, /without a count/],
    [125, /Forget this radio/],
    [126, /hops/],
    [127, /radio for groups/i],
    [128, /Add people/],
  ])("records departure %i with what was built, why, the design and a question", (n, title) => {
    const body = item(n);
    expect(body.split("\n")[0]).toMatch(title);
    for (const field of ["**Built:**", "**Why:**", "**Design:**", "**Question for Brian:**", "**Where:**"]) {
      expect(body, `${n} ${field}`).toContain(field);
    }
    expect(decisions, `summary row ${n}`).toMatch(new RegExp(`^\\| ${n} \\| (Calls|Radio) \\|`, "m"));
  });

  it("counts its items right", () => {
    const items = new Set([...decisions.matchAll(/^### (\d+)\. /gm)].map((m) => Number(m[1])));
    const count = Number(/There are \*\*(\d+) items\*\*/.exec(decisions)?.[1]);
    expect(count).toBe(Math.max(...items));
  });
});
