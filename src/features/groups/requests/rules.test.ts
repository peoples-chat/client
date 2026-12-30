// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-iosTests/ConversationInvitePresentationTests.swift
import { describe, expect, it } from "vitest";
import type { ConversationMessage } from "../../../backend/backend";
import { blockTarget, declinePlan, hasMessage, inviterId, inviterName, showsNotInContacts } from "./rules";

/** A row of `kind`, with what the core says it is (conversation/content.rs). */
const row = (kind: number) =>
  ({
    timeline: { content: kind === 1210 ? { type: "system" } : kind === 1068 ? { type: "poll" } : { type: "text" } },
  }) as unknown as ConversationMessage;

describe("what there is to read", () => {
  it("is messages, and not lines about the group", () => {
    expect(hasMessage([])).toBe(false);
    expect(hasMessage([row(1210)])).toBe(false);
    expect(hasMessage([row(1210), row(9)])).toBe(true);
    expect(hasMessage([row(1068)])).toBe(true);
  });
});

describe("who invited", () => {
  it("is compared without spaces and case", () => {
    expect(inviterId(" ABCD ")).toBe("abcd");
    expect(inviterId("  ")).toBeNull();
    expect(inviterId(null)).toBeNull();
  });

  it("has a name that is safe to show, or none", () => {
    expect(inviterName("  Astrid \n Holm ")).toBe("Astrid Holm");
    expect(inviterName(" ​ ")).toBeNull();
  });
});

describe("a request (m-request)", () => {
  const own = "a".repeat(64);
  const peer = "B".repeat(64);
  const inviter = "c".repeat(64);

  it("blocks the other person of a chat of two, or who invited to a group, and never the account itself", () => {
    expect(blockTarget({ direct: true, peerId: peer, inviterIdHex: inviter, ownAccountIdHex: own })).toBe("b".repeat(64));
    expect(blockTarget({ direct: false, peerId: null, inviterIdHex: inviter, ownAccountIdHex: own })).toBe(inviter);
    expect(blockTarget({ direct: false, peerId: null, inviterIdHex: null, ownAccountIdHex: own })).toBeNull();
    expect(blockTarget({ direct: false, peerId: null, inviterIdHex: own, ownAccountIdHex: own.toUpperCase() })).toBeNull();
    expect(blockTarget({ direct: true, peerId: null, inviterIdHex: inviter, ownAccountIdHex: own })).toBeNull();
  });

  it("says 'Not in your contacts' of a person the account is known not to follow", () => {
    expect(showsNotInContacts(true, false)).toBe(true);
    expect(showsNotInContacts(true, true)).toBe(false);
    expect(showsNotInContacts(true, null)).toBe(false);
    expect(showsNotInContacts(false, false)).toBe(false);
  });
});

describe("declining", () => {
  const admin = { requiresSelfDemoteBeforeLeave: true, isSelfAdmin: true, isLastAdmin: false };

  it("takes a step down first for an admin, and cannot be done by the only one", () => {
    expect(declinePlan(admin)).toBe("stepDownFirst");
    expect(declinePlan({ ...admin, isLastAdmin: true })).toBe("blocked");
    expect(declinePlan({ ...admin, requiresSelfDemoteBeforeLeave: false })).toBe("decline");
    expect(declinePlan(null)).toBe("decline");
  });
});
