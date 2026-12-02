// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-iosTests/GroupMemberOutcomePresentationTests.swift and
// whitenoise-mac/whitenoise-macTests/AdminInviteDeclineTests.swift
import { describe, expect, it } from "vitest";
import { BackendError } from "../../backend/call";
import type { MemberResolutionStatus } from "../../backend/backend";
import { skippedFailure } from "../people/startChat";
import {
  declineRequiresStepDown,
  leftOutMessage,
  leftOutNotice,
  missingKeyPackageMessage,
  type NotAddedReason,
  needsAppUpdateMessage,
  notAddedMessage,
  notAddedReason,
} from "./memberResolution";

const robin = "a".repeat(64);
const outcome = (status: MemberResolutionStatus, accountIdHex = robin) => ({
  accountIdHex,
  status,
  selectedDeviceCount: status === "selected" ? 1 : 0,
});
const named = () => "Robin";
const unnamed = () => null;

describe("why somebody was not added", () => {
  it.each<[MemberResolutionStatus, NotAddedReason | null]>([
    ["selected", null],
    ["missingKeyPackage", "notOnApp"],
    // As iOS: an incompatible key package is an app that is out of date, not somebody to invite.
    ["incompatibleKeyPackage", "needsAppUpdate"],
    ["obsoleteKeyPackage", "needsAppUpdate"],
    ["invalidKeyPackage", "noCompatibleKey"],
    ["missingInboxRoute", "noInbox"],
    ["incomplete", "incomplete"],
  ])("%s is %s", (status, reason) => {
    expect(notAddedReason(status)).toBe(reason);
  });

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

  it("is said the same for a refusal that names whom it could not reach", () => {
    const refusal = (reason: "notFound" | "obsoleteOnly") =>
      new BackendError({ code: "MissingKeyPackage", account: robin, reason });
    expect(missingKeyPackageMessage(refusal("notFound"), named)).toBe(notAddedMessage("notOnApp", "Robin"));
    expect(missingKeyPackageMessage(refusal("obsoleteOnly"), unnamed)).toBe(needsAppUpdateMessage(null));
    expect(missingKeyPackageMessage(new BackendError({ code: "RuntimeBusy" }), named)).toBeNull();
  });

  it("is said the same when a chat with one person could not be started", () => {
    for (const status of ["obsoleteKeyPackage", "incompatibleKeyPackage", "missingInboxRoute", "incomplete"] as const) {
      const reason = notAddedReason(status);
      expect(reason).not.toBeNull();
      if (reason === null) continue;
      expect(skippedFailure([outcome(status)], "Robin")).toEqual({ kind: "error", message: notAddedMessage(reason, "Robin") });
    }
    // Who has nothing a message could be sent to is offered an invitation to the app.
    expect(skippedFailure([outcome("missingKeyPackage")], "Robin")).toEqual({ kind: "invite" });
    expect(skippedFailure([outcome("invalidKeyPackage")], "Robin")).toEqual({ kind: "invite" });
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
