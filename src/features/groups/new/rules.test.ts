// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-iosTests/NewChatFlowViewModelTests.swift, RecipientSelectionTests.swift and
// GroupRetentionPresentationTests.swift. Who was left out: ../memberResolution.test.ts.
import { describe, expect, it } from "vitest";
import {
  canCreate,
  isChosen,
  normalizedDescription,
  normalizedName,
  retentionLabel,
  retentionPresets,
  withMember,
  withoutMember,
} from "./rules";

const a = { accountIdHex: "aa".repeat(32) };
const b = { accountIdHex: "bb".repeat(32) };
const upperA = { accountIdHex: "AA".repeat(32) };

describe("what a group is called", () => {
  it("is one line of visible text, of at most 100 characters", () => {
    expect(normalizedName("  Project \n North  ")).toBe("Project North");
    expect(normalizedName("‮​ ㅤ")).toBe("");
    expect(normalizedName("x".repeat(120))).toBe("x".repeat(100));
  });

  it("is described in at most 280 characters, or not at all", () => {
    expect(normalizedDescription("  Planning room  ")).toBe("Planning room");
    expect(normalizedDescription("a\r\n\r\n\r\n\r\nb")).toBe("a\n\nb");
    expect(normalizedDescription(" \n ")).toBeNull();
    expect(normalizedDescription("x".repeat(300))).toBe("x".repeat(280));
  });
});

describe("who is chosen", () => {
  it("is in the order of choosing, each once, whatever the case of the key", () => {
    expect(withMember([a], b)).toEqual([a, b]);
    expect(withMember([a, b], upperA)).toEqual([a, b]);
    expect(isChosen([a], upperA)).toBe(true);
    expect(withoutMember([a, b], upperA)).toEqual([b]);
  });
});

describe("creating", () => {
  it("takes somebody or a name that says something, and only once at a time", () => {
    expect(canCreate({ members: 0, name: "", creating: false })).toBe(false);
    expect(canCreate({ members: 0, name: " ​ ", creating: false })).toBe(false);
    expect(canCreate({ members: 0, name: "Choir", creating: false })).toBe(true);
    expect(canCreate({ members: 1, name: "", creating: false })).toBe(true);
    expect(canCreate({ members: 1, name: "Choir", creating: true })).toBe(false);
  });
});

describe("the timer", () => {
  it("is off or one of seven lengths", () => {
    expect(retentionPresets.map(retentionLabel)).toEqual([
      "Off",
      "30 seconds",
      "5 minutes",
      "1 hour",
      "8 hours",
      "1 day",
      "7 days",
      "30 days",
    ]);
  });
});
