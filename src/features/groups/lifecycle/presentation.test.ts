// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-mac/whitenoise-macTests/ChatConfirmationSubjectTests.swift, whitenoise-ios/whitenoise-iosTests/
// GroupRecoveryModelTests.swift and QuarantinedGroupsViewModelTests.swift
import { describe, expect, it } from "vitest";
import type { GroupRecoveryStatus, GroupRejoinInvitation } from "../../../backend/backend";
import {
  confirmationSubject,
  containsDisplayedOffer,
  handoffExplanation,
  leaveLabel,
  leaveMessage,
  leaveTitle,
  localDeleteMessage,
  localDeleteTitle,
  preselectedSuccessor,
  quarantineReason,
  recoveryNeedsAttention,
  refusalMessage,
  relayHost,
  sortedQuarantined,
  successorSubtitles,
} from "./presentation";

const me = { isSelf: true, name: "Me" };
const bo = { isSelf: false, name: "Bo" };
const cy = { isSelf: false, name: "Cy" };
const nameOf = (member: { name: string }) => member.name;

describe("how a dialog names the chat", () => {
  it("quotes a group's own name", () => {
    const subject = confirmationSubject("  Book club ", [me, bo, cy], nameOf);
    expect(subject).toEqual({ type: "namedGroup", name: "Book club" });
    expect(leaveTitle(subject)).toBe("Leave “Book club”?");
    expect(localDeleteTitle(subject)).toBe("Delete “Book club” from this device?");
    expect(handoffExplanation(subject)).toBe(
      "You're the only admin of “Book club”. Pick who takes over, and you'll leave once they're admin.",
    );
    expect(leaveLabel(subject)).toBe("Leave Group");
  });

  it("drops the name of an unnamed group instead of quoting a placeholder", () => {
    const subject = confirmationSubject("", [me, bo, cy], nameOf);
    expect(subject).toEqual({ type: "unnamedGroup" });
    expect(leaveTitle(subject)).toBe("Leave this group?");
    expect(localDeleteTitle(subject)).toBe("Remove this conversation from this device?");
    expect(handoffExplanation(subject)).toContain("You're the only admin of this chat.");
  });

  it("addresses the one other person of an unnamed chat", () => {
    const subject = confirmationSubject("", [me, bo], nameOf);
    expect(subject).toEqual({ type: "directChat", peerName: "Bo" });
    expect(leaveTitle(subject)).toBe("Leave your chat with Bo?");
    expect(localDeleteTitle(subject)).toBe("Delete your chat with Bo from this device?");
    expect(leaveLabel(subject)).toBe("Leave Chat");
  });

  it("says neither when nobody else is there", () => {
    const subject = confirmationSubject("", [me], nameOf);
    expect(subject).toEqual({ type: "unnamedChat" });
    expect(leaveTitle(subject)).toBe("Leave this chat?");
  });

  it("does not tell a direct chat it leaves a group, and says when the account steps down first", () => {
    const group = { type: "unnamedGroup" } as const;
    const chat = { type: "unnamedChat" } as const;
    expect(leaveMessage(group, false)).toBe("You will no longer receive messages from this group on this account.");
    expect(leaveMessage(group, true)).toBe(
      "You'll step down as admin first, then stop receiving messages from this group.",
    );
    expect(leaveMessage(chat, false)).toBe("You will no longer receive messages from this chat on this account.");
    expect(leaveMessage(chat, true)).toBe("You'll step down as admin first, then stop receiving messages from this chat.");
  });

  it("promises a later invitation only while the group goes on", () => {
    expect(localDeleteMessage("active")).toContain("you can be re-added later");
    expect(localDeleteMessage("ending")).toBe("Deletes this chat's local history from this device.");
    expect(localDeleteMessage("ended")).toBe("Deletes this chat's local history from this device.");
  });
});

describe("the successor", () => {
  it("is chosen only when there is one", () => {
    expect(preselectedSuccessor([{ memberIdHex: "a" }])).toBe("a");
    expect(preselectedSuccessor([{ memberIdHex: "a" }, { memberIdHex: "b" }])).toBeNull();
    expect(preselectedSuccessor([])).toBeNull();
  });

  // #1059, 5.3.23: names, and the short key only where two candidates share a name.
  it("is named without a key, unless another has the same name", () => {
    const npub = (tail: string) => `npub1${"q".repeat(50)}${tail}`;
    const candidates = [
      { npub: npub("aaaaaaaa"), name: "Bo" },
      { npub: npub("bbbbbbbb"), name: " bo " },
      { npub: npub("cccccccc"), name: "Cy" },
    ];
    expect(successorSubtitles(candidates, nameOf)).toEqual(["npub1qqq…aaaaaaaa", "npub1qqq…bbbbbbbb", undefined]);
    expect(successorSubtitles(candidates.slice(1), nameOf)).toEqual([undefined, undefined]);
  });
});

describe("refusals", () => {
  it("names one relay by its host", () => {
    expect(relayHost("wss://relay.example/path")).toBe("relay.example");
    expect(relayHost("not a url")).toBeNull();
    expect(refusalMessage([{ relayUrl: "wss://relay.example", cause: "rejected" }])).toBe(
      "relay.example refused a group change you made. Members who use only that relay may not get it.",
    );
    expect(refusalMessage([{ relayUrl: "wss://relay.example", cause: "tooLarge" }])).toContain("because it was too large");
  });

  it("counts a relay without a usable address, and several", () => {
    expect(refusalMessage([{ relayUrl: "nonsense", cause: "rejected" }])).toBe(
      "1 relay refused a group change you made. Members who use only those relays may not get it.",
    );
    expect(
      refusalMessage([
        { relayUrl: "wss://a.example", cause: "tooLarge" },
        { relayUrl: "wss://b.example", cause: "rejected" },
      ]),
    ).toBe("2 relays refused a group change you made. Members who use only those relays may not get it.");
  });
});

describe("recovery", () => {
  const status: GroupRecoveryStatus = {
    groupIdHex: "aa",
    automaticRecoveryFailed: false,
    pendingReinvites: 0,
    failedReinvites: 0,
    rejoinInvitations: [],
    historyMayBeIncomplete: false,
    historyNoticeIds: [],
  };
  const offer: GroupRejoinInvitation = { welcomeIdHex: "01", welcomerAccountIdHex: "02", epoch: "3", localStateToken: "04" };

  it("needs attention for a failure, re-invitations or an offer, not for history alone", () => {
    expect(recoveryNeedsAttention(null)).toBe(false);
    expect(recoveryNeedsAttention(status)).toBe(false);
    expect(recoveryNeedsAttention({ ...status, historyMayBeIncomplete: true })).toBe(false);
    expect(recoveryNeedsAttention({ ...status, automaticRecoveryFailed: true })).toBe(true);
    expect(recoveryNeedsAttention({ ...status, pendingReinvites: 1 })).toBe(true);
    expect(recoveryNeedsAttention({ ...status, failedReinvites: 1 })).toBe(true);
    expect(recoveryNeedsAttention({ ...status, rejoinInvitations: [offer] })).toBe(true);
  });

  it("decides only on an offer exactly as it is shown", () => {
    const shown = { ...status, rejoinInvitations: [offer] };
    expect(containsDisplayedOffer(offer, shown)).toBe(true);
    expect(containsDisplayedOffer({ ...offer, localStateToken: "05" }, shown)).toBe(false);
    expect(containsDisplayedOffer({ ...offer, epoch: "4" }, shown)).toBe(false);
    expect(containsDisplayedOffer({ ...offer, welcomerAccountIdHex: "09" }, shown)).toBe(false);
  });
});

describe("quarantine", () => {
  it("offers a retry for every reason but a failed rewind", () => {
    expect(quarantineReason("openMlsLoadFailed").allowsRetry).toBe(true);
    expect(quarantineReason("pendingCommitRecoveryFailed").title).toBe("Pending commit recovery failed");
    expect(quarantineReason("rewindRestoreFailed")).toMatchObject({ title: "Rewind restore failed", allowsRetry: false });
  });

  it("sorts by group id", () => {
    expect(
      sortedQuarantined([
        { groupIdHex: "bb", reason: "openMlsLoadFailed" },
        { groupIdHex: "aa", reason: "openMlsLoadFailed" },
      ]).map((group) => group.groupIdHex),
    ).toEqual(["aa", "bb"]);
  });
});
