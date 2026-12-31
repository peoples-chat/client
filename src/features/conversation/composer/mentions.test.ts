// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/ComposerMentionQueryTests.swift (what is typed). What
// becomes a mention is the core's: core/crates/domain/src/conversation/composer/mentions_tests.rs.
import { describe, expect, test } from "vitest";
import { fakePeople } from "../../../backend/fake";
import { activeQuery, matching, type MentionCandidate } from "./mentions";

const npubs = fakePeople.map(({ npub }) => npub);
const [anaKey = "", benKey = ""] = npubs;
const candidate = (displayName: string, npub: string): MentionCandidate => ({ displayName, npub, accountIdHex: `id-${displayName}` });
const ana = candidate("Ana", anaKey);
const ben = candidate("Ben", benKey);

describe("what is being typed", () => {
  test.each([
    ["@", ""],
    ["hi @an", "an"],
    ["line\n@an", "an"],
  ])("%j", (text, query) => expect(activeQuery(text)?.query).toBe(query));

  test.each(["", "hi", "me@example", "@ana hi", "@ana\n", `@${anaKey}`])("nothing in %j", (text) =>
    expect(activeQuery(text)).toBeNull(),
  );

  test("matches names and keys, eight at most", () => {
    expect(matching([ana, ben], "AN")).toEqual([ana]);
    expect(matching([ana, ben], benKey.slice(0, 12))).toEqual([ben]);
    expect(matching([ana, ben], "")).toEqual([ana, ben]);
    expect(matching(Array.from({ length: 12 }, () => ana), "a")).toHaveLength(8);
  });
});
