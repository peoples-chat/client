// SPDX-License-Identifier: AGPL-3.0-only
// The wall on a profile waits for its back end. This checks that docs/wall-plan.md, which says how to build it, still fits the
// code, and that the app's own back end does not have it by accident. Both go when the wall is turned on.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createFakeWall } from "./backend/fake/wall";
import { mostUp } from "./backend/wall";
import { longest } from "./features/wall/look";

const plan = readFileSync("docs/wall-plan.md", "utf8");

describe("the wall's plan", () => {
  it("is still a plan: the app's back end has no wall", () => {
    expect(readFileSync("src/backend/tauri.ts", "utf8")).not.toMatch(/^\s*wall\b/m);
    expect(plan).toContain("switched off");
  });

  it("names every call the back end has to answer", () => {
    for (const call of Object.keys(createFakeWall())) expect(plan, call).toContain(`\`${call}`);
  });

  it("names files that exist", () => {
    const named = [...plan.matchAll(/`((?:src-tauri|src|docs|tests)\/[\w./-]+)`/g)].map((match) => match[1] ?? "");
    expect(named.length).toBeGreaterThan(12);
    expect(named.filter((path) => !existsSync(path))).toEqual([]);
  });

  it("gives the limits the front end has", () => {
    expect(mostUp).toBe(5);
    expect(plan).toContain(`title and maker ${longest.title} characters, why ${longest.why}`);
    expect(longest.by).toBe(longest.title);
  });
});
