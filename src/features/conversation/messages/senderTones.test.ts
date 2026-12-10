// SPDX-License-Identifier: AGPL-3.0-only
// UI spec U26: the colours of names in a group are given out among its members.
import { describe, expect, it } from "vitest";
import { paletteIndex } from "../../../ui";
import { groupTones, hashedTone, senderTones, toneOf } from "./senderTones";

/** Keys that are the same in every run: a 64-bit generator, written out as hex. */
function keys(count: number, seed: number): string[] {
  let state = BigInt(seed) * 0x9e3779b97f4a7c15n + 1n;
  const next = () => {
    state = BigInt.asUintN(64, state * 6364136223846793005n + 1442695040888963407n);
    return state.toString(16).padStart(16, "0");
  };
  return Array.from({ length: count }, () => next() + next() + next() + next());
}

describe("the names' colours in a group", () => {
  it("are eight, none of them honey (U15)", () => {
    expect(senderTones).toHaveLength(8);
    expect(new Set(senderTones).size).toBe(8);
    expect(senderTones).not.toContain("honey");
  });

  it("differ for every member of a group of eight", () => {
    for (let seed = 0; seed < 500; seed += 1) {
      const members = keys(8, seed);
      const tones = groupTones(members);
      expect(new Set(members.map((id) => tones.get(id))).size, `seed ${seed}`).toBe(8);
    }
  });

  it("differ in smaller groups too, where a hash alone would share one", () => {
    // Six people where the hash gives two of them the same colour.
    const clashing = Array.from({ length: 500 }, (_, seed) => keys(6, 1000 + seed)).find(
      (members) => new Set(members.map((id) => paletteIndex(id, 8))).size < 6,
    );
    expect(clashing).toBeDefined();
    const members = clashing ?? [];
    const tones = groupTones(members);
    expect(new Set(members.map((id) => tones.get(id))).size).toBe(6);
  });

  it("are the same on every device: in any order and any case", () => {
    const members = keys(7, 42);
    const here = groupTones(members);
    const there = groupTones([...members].reverse().map((id) => id.toUpperCase()));
    expect([...there.entries()].sort()).toEqual([...here.entries()].sort());
  });

  it("keep the hash's colour where nobody else has it", () => {
    const [only = ""] = keys(1, 7);
    expect(groupTones([only]).get(only)).toBe(hashedTone(only));
  });

  it("give every member of a bigger group a colour, eight of them in use", () => {
    const members = keys(12, 3);
    const tones = groupTones(members);
    expect(tones.size).toBe(12);
    expect(new Set(tones.values()).size).toBe(8);
  });

  it("are the hash's for somebody no longer a member, or before the group is read", () => {
    const [member = "", gone = ""] = keys(2, 9);
    const tones = groupTones([member]);
    expect(toneOf(tones, gone)).toBe(hashedTone(gone));
    expect(toneOf(undefined, member)).toBe(hashedTone(member));
    expect(toneOf(tones, member.toUpperCase())).toBe(tones.get(member));
  });
});
