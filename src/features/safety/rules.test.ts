// SPDX-License-Identifier: AGPL-3.0-only
// What blocking, reporting and the notices decide, as White Noise decides it.
import { describe, expect, it } from "vitest";
import { t } from "../../i18n";
import {
  accountNotices,
  blockAction,
  blockedCount,
  blockedRows,
  blockReportFollowUp,
  canBlock,
  canReviewReports,
  eligibility,
  explanationLimit,
  historyMessage,
  isNewerRevision,
  limitedExplanation,
  normalizedAccountId,
  otherAuthor,
  outcomeText,
  reportReasons,
  submissionPlan,
  teamFailure,
} from "./rules";

const own = "a".repeat(64);
const ana = "b".repeat(64);
const ben = "c".repeat(64);
const user = (publicKey: string) => ({ publicKey, isPrivate: true, createdAtMs: 0 });

describe("the blocked people", () => {
  it("are one row a key, by name, then by key", () => {
    const names: Record<string, string | null> = { [ana]: "zoë", [ben]: "Ben", ["d".repeat(64)]: null };
    const rows = blockedRows([user(ana), user(ana.toUpperCase()), user(ben), user("d".repeat(64))], (id) => names[id] ?? null);
    expect(rows.map(({ accountIdHex }) => accountIdHex)).toEqual([ben, "d".repeat(64), ana]);
  });

  // #1005: Privacy's Blocked row counts what the page lists.
  it("are counted as the page lists them, each key once", () => {
    const users = [user(ana), user(ana.toUpperCase()), user(ben)];
    expect(blockedCount(users)).toBe(blockedRows(users, () => null).length);
    expect(blockedCount(users)).toBe(2);
    expect(blockedCount([])).toBe(0);
  });

  it("are anybody but the account itself", () => {
    expect(canBlock(ana, own)).toBe(true);
    expect(canBlock(own.toUpperCase(), own)).toBe(false);
    expect(canBlock(null, own)).toBe(false);
    expect(canBlock(ana, null)).toBe(false);
  });

  it("change in one direction at a time", () => {
    const shown = { loaded: true, publishing: null, uncertain: false, blocked: false, target: ana };
    expect(blockAction(shown)).toEqual({ type: "ready", blocked: false });
    expect(blockAction({ ...shown, loaded: false })).toEqual({ type: "inert", blocked: false });
    expect(blockAction({ ...shown, uncertain: true, blocked: true })).toEqual({ type: "inert", blocked: true });
    expect(blockAction({ ...shown, target: null })).toEqual({ type: "inert", blocked: false });
    expect(blockAction({ ...shown, publishing: true })).toEqual({ type: "publishing", blocking: true });
  });

  it("follow MDK's revisions, which only go up and may not fit a number", () => {
    expect(isNewerRevision("3", null)).toBe(true);
    expect(isNewerRevision("3", "3")).toBe(false);
    expect(isNewerRevision("18446744073709551615", "9007199254740993")).toBe(true);
    expect(isNewerRevision("x", "1")).toBe(false);
  });

  it("Block and Report reports after a confirmed block, waits for a retry, and else gives up", () => {
    expect(blockReportFollowUp({ confirmed: true, retryPending: false, sameAccount: true })).toBe("send");
    expect(blockReportFollowUp({ confirmed: false, retryPending: true, sameAccount: true })).toBe("wait");
    expect(blockReportFollowUp({ confirmed: false, retryPending: false, sameAccount: true })).toBe("drop");
    expect(blockReportFollowUp({ confirmed: true, retryPending: false, sameAccount: false })).toBe("drop");
  });
});

describe("a message's Report and Block", () => {
  const theirs = { direction: "received", sender: ana.toUpperCase(), deleted: false, messageIdHex: "e".repeat(64) };
  const is = { own, group: true, bubble: true, teamAvailable: false, canBlock: () => true };

  it("are for somebody else's live message with a valid key", () => {
    expect(otherAuthor(theirs, own)).toBe(ana);
    expect(otherAuthor({ ...theirs, direction: "sent" }, own)).toBeNull();
    expect(otherAuthor({ ...theirs, sender: own }, own)).toBeNull();
    expect(otherAuthor({ ...theirs, deleted: true }, own)).toBeNull();
    expect(otherAuthor({ ...theirs, sender: "npub1nobody" }, own)).toBeNull();
    expect(normalizedAccountId(` ${ana}`)).toBeNull();
  });

  it("report to the group only in a group, and to the team only with one", () => {
    expect(eligibility(theirs, is)).toEqual({ toGroup: true, toTeam: false, canBlock: true, author: ana });
    expect(eligibility(theirs, { ...is, group: false })).toEqual({ toGroup: false, toTeam: false, canBlock: true, author: ana });
    expect(eligibility(theirs, { ...is, group: false, teamAvailable: true }).toTeam).toBe(true);
    // Somebody blocked, or a change under way: no Block.
    expect(eligibility(theirs, { ...is, canBlock: () => false }).canBlock).toBe(false);
    // A line is no message, and a message on its way has no id the group knows.
    expect(eligibility(theirs, { ...is, bubble: false }).author).toBeNull();
    expect(eligibility({ ...theirs, messageIdHex: "pending:1" }, is).toGroup).toBe(false);
  });

  it("offers the reasons of White Noise, in its order", () => {
    expect(reportReasons).toEqual(["spam", "nudity", "malware", "profanity", "illegal", "impersonation", "other"]);
    expect(reportReasons.map((reason) => t(`safety.reason-${reason}`))).toEqual([
      "Spam",
      "Nudity",
      "Malware",
      "Profanity",
      "Illegal content",
      "Impersonation",
      "Other",
    ]);
  });

  it("cuts an explanation at 1,000 characters, not at UTF-16 units", () => {
    expect(explanationLimit).toBe(1000);
    expect(limitedExplanation("é".repeat(1001))).toBe("é".repeat(1000));
    expect([...limitedExplanation("😀".repeat(1001))]).toHaveLength(1000);
    expect(limitedExplanation("short")).toBe("short");
  });
});

describe("a submit", () => {
  it("goes where it can, and once the group has it, only the copy is sent again", () => {
    expect(submissionPlan({ toGroup: true, toTeam: true, groupDone: false, committedToTeam: null })).toEqual({
      toGroup: true,
      toTeam: true,
    });
    expect(submissionPlan({ toGroup: false, toTeam: false, groupDone: false, committedToTeam: null })).toBeNull();
    expect(submissionPlan({ toGroup: true, toTeam: false, groupDone: true, committedToTeam: true })).toEqual({
      toGroup: false,
      toTeam: true,
    });
    expect(submissionPlan({ toGroup: true, toTeam: true, groupDone: true, committedToTeam: false })).toBeNull();
  });

  it("says how far each part went, never more", () => {
    expect(outcomeText("Sent to the group.", null, t)).toBe("Sent to the group.");
    expect(outcomeText(null, "acceptedPending", t)).toBe("Saved and waiting to send to the peoples.chat team.");
    expect(outcomeText("Saved and waiting to send.", "completionUnknown", t)).toBe(
      "Saved and waiting to send. Saved; delivery to the peoples.chat team is pending confirmation.",
    );
    expect(outcomeText(null, null, t)).toBeUndefined();
    expect(teamFailure(null, "Try later.", t)).toBe("Try later.");
    expect(teamFailure("Sent to the group.", "Try later.", t)).toBe(
      "Sent to the group. The copy to peoples.chat couldn't be sent. Try again.",
    );
  });
});

describe("reports and notices", () => {
  it("are reviewed by active admins only", () => {
    expect(canReviewReports({ isSelfAdmin: true, participation: "active" })).toBe(true);
    expect(canReviewReports({ isSelfAdmin: true, participation: "leaving" })).toBe(false);
    expect(canReviewReports({ isSelfAdmin: false, participation: "active" })).toBe(false);
  });

  it("of the account are those without a group, each in White Noise's words", () => {
    const notices = [
      { noticeId: "1", cause: "deliveryLoss" as const, groupIdHex: null, parkedAtMs: null },
      { noticeId: "2", cause: "epochGap" as const, groupIdHex: "01", parkedAtMs: null },
    ];
    expect(accountNotices(notices).map(({ noticeId }) => noticeId)).toEqual(["1"]);
    expect(historyMessage("notificationLoss", t)).toBe("Some messages may not have reached this device.");
    expect(historyMessage("beforeRejoin", t)).toBe(
      "You rejoined this chat. Messages from before you rejoined may be missing.",
    );
  });
});
