// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { GroupChangeNotDelivered, GroupNotice, GroupNoticeRaised } from "../../../backend/backend";
import { NoticeAnnouncements, noticeText, retainedNotice, rewindRestoreNotices } from "./notices";

type Refused = Extract<GroupNotice, { type: "intentRefused" }>;
const refused = (change: Partial<Refused> = {}): Refused => ({
  type: "intentRefused",
  intentIdHex: "01",
  intentKind: "invite",
  reason: "not_group_admin",
  artifact: null,
  ...change,
});
const superseded = (kind: string, outcome: string): GroupNotice => ({
  type: "changeSuperseded",
  commitIdHex: "02",
  kind,
  outcome,
});

describe("a change that was not made", () => {
  it.each([
    ["invite", "Invitation not sent"],
    ["remove_members", "Member not removed"],
    ["update_group_data", "Group details not updated"],
    ["update_app_components", "Group details not updated"],
    ["leave", "Couldn't leave group"],
    ["disband", "Couldn't end the group"],
    ["enable_disbanding", "Couldn't end the group"],
    ["app_message", "Message not sent"],
    ["something_new", "Group change not made"],
  ])("is named by its kind: %s", (intentKind, title) => {
    expect(noticeText(refused({ intentKind }))?.title).toBe(title);
  });

  it.each([
    ["not_group_admin", "You're no longer an admin of this group."],
    ["not_a_member", "You're no longer a member of this group."],
    ["not_delivered", "It didn't reach any of the group's relays. Check your connection, then try again."],
    ["refused", "The group's relays refused it. Check the chat, then try again."],
    ["PRIVATE", "The group changed while this was waiting to send. Check the chat, then try again."],
  ])("says why, never with MDK's own tag: %s", (reason, message) => {
    const notice: GroupNotice = { type: "changeNotDelivered", commitIdHex: "02", intentKind: "invite", reason };
    expect(noticeText(notice)?.message).toBe(message);
  });

  it("says what was too large", () => {
    const messages = [null, "welcome", "applicationMessage", "commit"].map(
      (artifact) => noticeText(refused({ reason: "event_too_large", artifact: artifact as Refused["artifact"] }))?.message,
    );
    expect(messages[0]).toBe(messages[3]);
    expect(new Set(messages).size).toBe(3);
  });

  it("is to be reviewed when another went before it, and nothing when MDK made it again", () => {
    expect(noticeText(superseded("invite", "reissued"))).toBeNull();
    const message = (kind: string, outcome: string) => noticeText(superseded(kind, outcome))?.message;
    expect(message("invite", "already_satisfied")).toContain("replaced your change");
    expect(message("invite", "not_member")).toContain("no longer a member");
    expect(message("invite", "reinvite_required")).toContain("before inviting again");
    expect(message("remove_members", "conflict")).toContain("member removal");
    expect(message("group_profile", "abandoned")).toContain("group update was superseded");
  });

  it("asks for a restart when only that helps", () => {
    expect(noticeText({ type: "rewindRestoreFailed" })?.title).toBe("Restart peoples.chat");
  });
});

describe("what happened before anybody listened", () => {
  it("is the newest change that was given up", () => {
    const change = (commitIdHex: string, at: number): GroupChangeNotDelivered => ({
      groupIdHex: "ab",
      commitIdHex,
      queuedIntentIdHex: null,
      intentKind: "invite",
      reason: "refused",
      at,
    });
    expect(retainedNotice("me", [])).toBeNull();
    expect(retainedNotice("me", [change("01", 1), change("03", 3), change("02", 2)])).toEqual({
      accountIdHex: "me",
      groupIdHex: "ab",
      notice: { type: "changeNotDelivered", commitIdHex: "03", intentKind: "invite", reason: "refused" },
    });
  });

  it("is each group that only a restart restores", () => {
    const notices = rewindRestoreNotices("me", [
      { groupIdHex: "ab", reason: "openMlsLoadFailed" },
      { groupIdHex: "cd", reason: "rewindRestoreFailed" },
    ]);
    expect(notices.map(({ groupIdHex }) => groupIdHex)).toEqual(["cd"]);
  });
});

describe("announcing", () => {
  const raised = (notice: GroupNotice, accountIdHex = "me"): GroupNoticeRaised => ({
    accountIdHex,
    groupIdHex: "ab",
    notice,
  });

  it("is once for each change, and for each account's group", () => {
    const announcements = new NoticeAnnouncements();
    expect(announcements.admit(raised(refused()))).toBe(true);
    expect(announcements.admit(raised(refused()))).toBe(false);
    expect(announcements.admit(raised(refused({ intentIdHex: "02" })))).toBe(true);
    const lost: GroupNotice = { type: "rewindRestoreFailed" };
    expect(announcements.admit(raised(lost))).toBe(true);
    expect(announcements.admit(raised(lost))).toBe(false);
    expect(announcements.admit(raised(lost, "other"))).toBe(true);
    expect(announcements.admit(raised(superseded("invite", "conflict")))).toBe(true);
  });

  it("forgets the oldest of many", () => {
    const announcements = new NoticeAnnouncements();
    for (let index = 0; index <= 64; index += 1) announcements.admit(raised(refused({ intentIdHex: `${index}` })));
    expect(announcements.admit(raised(refused({ intentIdHex: "1" })))).toBe(false);
    expect(announcements.admit(raised(refused({ intentIdHex: "0" })))).toBe(true);
  });
});
