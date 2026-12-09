// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: checks #387. The task list moved to GitHub; docs/scope.md keeps the one section of the old plan
// that records decisions, word for word, and nothing in the repository points at the removed files any more.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** The section "Later, not planned yet" as the old plan had it on 2026-12-09 (its lines 458 to 465). */
const later = `## Later, not planned yet

- From White Noise: backups, signing with a remote signer (NIP-46), forwarding and link previews, actions on notifications,
  threads, chat folders, audit log, updater and release.
- In the design only, later (Brian, 2026-12-02): radio (from the earlier client, once the core app is ready), guardian
  recovery and keyless linking (after the research is reviewed), invite links, group calls, receipts and typing, note to self.
- Needs an outside service, out of scope for now: signing keys and store accounts, push server and keys, TURN, GIF search.
- Dropped: verifying a contact, group permissions.
`;

describe("docs/scope.md", () => {
  const scope = readFileSync("docs/scope.md", "utf8");

  it("holds the old plan's section 'Later, not planned yet' unchanged", () => {
    expect(scope.endsWith(`\n${later}`)).toBe(true);
  });

  it("says where it came from and when that was removed", () => {
    const head = scope.slice(0, scope.indexOf(later));
    expect(head).toContain("`plan.md` in this folder");
    expect(head).toContain("removed on 2026-12-09");
  });
});

// The removed paths are built from parts, so that this file does not name them itself.
describe("the old plan and task files", () => {
  it("are gone", () => {
    expect(existsSync(["docs", "plan.md"].join("/"))).toBe(false);
    expect(existsSync(["docs", "tasks"].join("/"))).toBe(false);
  });

  it("are named by no tracked file", () => {
    const needles = [["docs", "plan.md"].join("/"), ["docs", "tasks"].join("/"), ["](plan", "md)"].join(".")];
    const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
    const hits = files
      .filter((file) => existsSync(file) && !/\.(png|jpe?g|gif|webp|ico|icns|ttf|otf|woff2?|mp3|ogg|wasm|so|a|jar)$/i.test(file))
      .flatMap((file) =>
        readFileSync(file, "utf8")
          .split("\n")
          .flatMap((line, index) => (needles.some((needle) => line.includes(needle)) ? [`${file}:${index + 1}`] : [])),
      );
    expect(hits).toEqual([]);
  });
});
