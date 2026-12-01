// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-macTests/MemberResolutionReportTests.swift
import { describe, expect, it } from "vitest";
import type { MemberResolutionOutcome, MemberResolutionStatus } from "../../backend/backend";
import { short } from "../settings/account/rules";
import {
  declineRequiresStepDown,
  hasUnnamedUnreachable,
  needsAppUpdateMessage,
  notAddedNotice,
  nothingAddedMessage,
  type SkipReason,
  skippedMembers,
  unreachableRecipientIds,
} from "./memberResolution";

const bob = { accountIdHex: "b".repeat(64), title: "Bob" };
const carol = "c".repeat(64);

const outcome = (accountIdHex: string, status: MemberResolutionStatus): MemberResolutionOutcome => ({
  accountIdHex,
  status,
  selectedDeviceCount: status === "selected" ? 1 : 0,
});

describe("what became of the people picked", () => {
  it.each<[MemberResolutionStatus, SkipReason | undefined]>([
    ["selected", undefined],
    ["missingKeyPackage", "unreachable"],
    ["invalidKeyPackage", "unreachable"],
    ["incompatibleKeyPackage", "unreachable"],
    ["missingInboxRoute", "unreachable"],
    ["obsoleteKeyPackage", "needsAppUpdate"],
    ["incomplete", "incomplete"],
  ])("%s is %s", (status, reason) => {
    const [skipped] = skippedMembers([outcome(bob.accountIdHex, status)], [bob]);
    expect(skipped?.reason).toBe(reason);
  });

  it("marks only those who cannot be reached", () => {
    const outcomes = [outcome(bob.accountIdHex.toUpperCase(), "missingKeyPackage"), outcome(carol, "incomplete")];
    const skipped = skippedMembers(outcomes, [bob]);
    expect([...unreachableRecipientIds(skipped)]).toEqual([bob.accountIdHex]);
    expect(hasUnnamedUnreachable(skipped)).toBe(false);
  });

  it("names an account nobody picked by its short id", () => {
    const stranger = "e".repeat(64);
    const skipped = skippedMembers([outcome(stranger, "missingKeyPackage")], [bob]);
    expect(unreachableRecipientIds(skipped).size).toBe(0);
    expect(hasUnnamedUnreachable(skipped)).toBe(true);
    expect(skipped[0]?.title).toBe(short(stranger));
  });

  it("names everybody left out in one sentence, in the order of the request", () => {
    const skipped = skippedMembers(
      [outcome(bob.accountIdHex, "obsoleteKeyPackage"), outcome(carol, "incomplete")],
      [bob],
    );
    expect(notAddedNotice(skipped)).toBe(`Couldn’t add Bob and ${short(carol)} to the group.`);
    expect(nothingAddedMessage(skipped)).toBe(
      `Bob needs to update their app before they can be invited. Couldn’t add ${short(carol)}. Try again in a moment.`,
    );
  });

  it("says to try again when the relays did not answer and nothing was created", () => {
    const skipped = skippedMembers([outcome(bob.accountIdHex, "incomplete")], [bob]);
    expect(nothingAddedMessage(skipped)).toBe("Couldn’t add Bob. Try again in a moment.");
  });

  it("leaves those who are marked to their marks", () => {
    const skipped = skippedMembers([outcome(bob.accountIdHex, "missingKeyPackage")], [bob]);
    expect(nothingAddedMessage(skipped)).toBeNull();
    expect(notAddedNotice(skipped)).toBe("Couldn’t add Bob to the group.");
  });

  it("has nothing to say when everybody was added", () => {
    const skipped = skippedMembers([outcome(bob.accountIdHex, "selected")], [bob]);
    expect(skipped).toEqual([]);
    expect(notAddedNotice(skipped)).toBeNull();
    expect(nothingAddedMessage(skipped)).toBeNull();
  });

  it("asks somebody without a name to update too", () => {
    expect(needsAppUpdateMessage(null)).toBe("This user needs to update their app before they can be invited.");
  });
});

describe("declining an invitation", () => {
  it("needs a step down of an admin who is not the last one", () => {
    const state = { requiresSelfDemoteBeforeLeave: true, isSelfAdmin: true, isLastAdmin: false };
    expect(declineRequiresStepDown(state)).toBe(true);
    expect(declineRequiresStepDown({ ...state, requiresSelfDemoteBeforeLeave: false })).toBe(false);
    expect(declineRequiresStepDown({ ...state, isSelfAdmin: false })).toBe(false);
    expect(declineRequiresStepDown({ ...state, isLastAdmin: true })).toBe(false);
  });
});
