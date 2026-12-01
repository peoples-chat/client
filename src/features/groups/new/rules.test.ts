// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-iosTests/NewChatFlowViewModelTests.swift, RecipientSelectionTests.swift,
// GroupMemberOutcomePresentationTests.swift and GroupRetentionPresentationTests.swift
import { describe, expect, it } from "vitest";
import type { MemberResolutionStatus } from "../../../backend/backend";
import {
  canCreate,
  isChosen,
  leftOutMessage,
  leftOutNotice,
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

describe("who was left out", () => {
  const outcome = (status: MemberResolutionStatus, accountIdHex = a.accountIdHex) => ({
    accountIdHex,
    status,
    selectedDeviceCount: status === "selected" ? 1 : 0,
  });
  const named = () => "Robin";
  const unnamed = () => null;

  it.each<[MemberResolutionStatus, string, string]>([
    ["missingKeyPackage", "Robin isn't on peoples.chat yet.", "This user isn't on peoples.chat yet."],
    [
      "obsoleteKeyPackage",
      "Robin needs to update their app before they can be invited.",
      "This user needs to update their app before they can be invited.",
    ],
    [
      "incompatibleKeyPackage",
      "Robin needs to update their app before they can be invited.",
      "This user needs to update their app before they can be invited.",
    ],
    [
      "invalidKeyPackage",
      "Robin hasn't published a compatible key package, so they can't be messaged yet.",
      "This person has no compatible invitation key available. Ask them to open peoples.chat and try again.",
    ],
    [
      "missingInboxRoute",
      "Robin’s message inbox has no relay peoples.chat can use.",
      "This person’s message inbox has no relay peoples.chat can use.",
    ],
    [
      "incomplete",
      "Couldn't finish looking up Robin on relays. Check your connection and try again.",
      "Couldn't finish looking this person up on relays. Check your connection and try again.",
    ],
  ])("says why: %s", (status, withName, withoutName) => {
    expect(leftOutMessage([outcome(status)], named)).toBe(withName);
    expect(leftOutMessage([outcome(status)], unnamed)).toBe(withoutName);
  });

  it("is nothing when everybody is in", () => {
    expect(leftOutNotice([outcome("selected")], named)).toBeNull();
    expect(leftOutMessage([outcome("selected")], named)).toBe("");
  });

  it("names three, and counts the others", () => {
    const five = [1, 2, 3, 4, 5].map((digit) => outcome("missingKeyPackage", `${digit}`.repeat(64)));
    const notice = leftOutNotice([outcome("selected"), ...five], (id) => `P${id[0]}`);
    expect(notice).toEqual({
      title: "Couldn't add 5 people",
      message:
        "P1 isn't on peoples.chat yet.\nP2 isn't on peoples.chat yet.\nP3 isn't on peoples.chat yet.\n2 more couldn't be added.",
    });
    expect(leftOutNotice([outcome("incomplete")], named)?.title).toBe("Couldn't add this person");
  });
});
