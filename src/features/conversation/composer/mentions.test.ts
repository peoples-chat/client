// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/ComposerMentionQueryTests.swift (the rules)
import { describe, expect, test } from "vitest";
import { fakePeople } from "../../../backend/fake";
import { activeQuery, canonical, displayed, isNpub, matching, type MentionCandidate, picked, reconciled, trimmed } from "./mentions";

const npubs = fakePeople.map(({ npub }) => npub);
const [anaKey = "", benKey = ""] = npubs;
const candidate = (displayName: string, npub: string): MentionCandidate => ({ displayName, npub, accountIdHex: `id-${displayName}` });
const ana = candidate("Ana", anaKey);
const ben = candidate("Ben", benKey);
const names = new Map([
  [anaKey, "Ana"],
  [benKey, "Ben"],
]);

test("a key is one only with its checksum", () => {
  for (const npub of npubs) expect(isNpub(npub)).toBe(true);
  expect(isNpub(anaKey.replace(/.$/, (last) => (last === "q" ? "p" : "q")))).toBe(false);
  expect(isNpub(anaKey.slice(0, -1))).toBe(false);
  expect(isNpub(`npub1${"b".repeat(58)}`)).toBe(false);
});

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

test("somebody picked is sent as their key", () => {
  const text = picked({ text: "hi @an", mentions: [] }, ana);
  expect(text.text).toBe("hi @Ana ");
  expect(canonical(text, [ana, ben])).toBe(`hi @${anaKey} `);
  // Before the members are known too, and after a new name.
  expect(canonical(text, null)).toBe(`hi @${anaKey} `);
  expect(canonical(text, [candidate("Anna", anaKey)])).toBe(`hi @${anaKey} `);
  // Not once they left.
  expect(canonical(text, [ben])).toBe("hi @Ana ");
});

test("a typed name is a mention when one member has it", () => {
  expect(canonical({ text: "@Ben, look", mentions: [] }, [ana, ben])).toBe(`@${benKey}, look`);
  expect(canonical({ text: "@Benno and a@Ben", mentions: [] }, [ana, ben])).toBe("@Benno and a@Ben");
  expect(canonical({ text: "@Ben", mentions: [] }, [ben, candidate("Ben", anaKey)])).toBe("@Ben");
  expect(canonical({ text: "@Ben", mentions: [] }, null)).toBe("@Ben");
  // The longer name wins.
  expect(canonical({ text: "@Ana Maria", mentions: [] }, [ana, candidate("Ana Maria", benKey)])).toBe(`@${benKey}`);
  // Picked is picked, whoever else has the name.
  const other = candidate("Ana", benKey);
  expect(canonical(picked({ text: "@", mentions: [] }, other), [ana, other])).toBe(`@${benKey} `);
});

test("a key that was typed stays", () => {
  expect(canonical({ text: `@${anaKey}!`, mentions: [] }, [ana])).toBe(`@${anaKey}!`);
  expect(canonical({ text: `@${anaKey}x`, mentions: [] }, [])).toBe(`@${anaKey}x`);
});

test("stored text is shown with names, and stored the same again", () => {
  const stored = `@${anaKey} and @${benKey}: hi, @${npubs[2]}`;
  const shown = displayed(stored, (npub) => names.get(npub));
  expect(shown.text).toBe(`@Ana and @Ben: hi, @${npubs[2]}`);
  expect(shown.mentions.map(({ displayName }) => displayName)).toEqual(["Ana", "Ben"]);
  expect(canonical(shown, null)).toBe(stored);
  expect(displayed(`a@${anaKey}`, (npub) => names.get(npub)).mentions).toEqual([]);
});

describe("edits", () => {
  const start = displayed(`@${anaKey} and @${benKey}`, (npub) => names.get(npub));
  const after = (text: string) => reconciled(start.mentions, start.text, text).map(({ displayName, start: at }) => [displayName, at]);

  test("outside move them", () => {
    expect(after("hi @Ana and @Ben")).toEqual([["Ana", 3], ["Ben", 12]]);
    expect(after("@Ana or @Ben")).toEqual([["Ana", 0], ["Ben", 8]]);
    expect(after("@Ana and @Ben!")).toEqual([["Ana", 0], ["Ben", 9]]);
  });

  test("inside take them away", () => {
    expect(after("@Ama and @Ben")).toEqual([["Ben", 9]]);
    expect(after("")).toEqual([]);
  });

  test("that leave it open which of two same names went take both away", () => {
    const twice = displayed(`@${anaKey} @${anaKey}`, (npub) => names.get(npub));
    expect(reconciled(twice.mentions, twice.text, "@Ana")).toEqual([]);
  });

  test("trimming keeps them", () => {
    const text = trimmed({ text: "  @Ana ", mentions: [{ start: 2, displayName: "Ana", npub: anaKey }] });
    expect(text).toEqual({ text: "@Ana", mentions: [{ start: 0, displayName: "Ana", npub: anaKey }] });
  });
});
