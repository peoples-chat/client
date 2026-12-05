// SPDX-License-Identifier: AGPL-3.0-only
import { waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type {
  CommandError,
  GroupChangeNotDelivered,
  GroupNotice,
  GroupNoticeRaised,
  MemberRef,
} from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { createFakeBackend, fakePeople } from "../../../backend/fake";
import { seedChats } from "../../../backend/fake/chats";
import { createToastStore } from "../../../ui/toasts";
import {
  createGroupNotices,
  NoticeAnnouncements,
  noticeText,
  retainedNotice,
  rewindRestoreNotices,
} from "./notices";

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

// whitenoise-ios/whitenoise-ios/Core/AppState.swift: handleRuntimeEvent and announceRetainedUndeliveredChange.
describe("telling them", () => {
  const [self, other] = fakePeople as [MemberRef, MemberRef];
  const groupId = (title: string) =>
    seedChats(self.accountIdHex).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
  const trip = groupId("Weekend trip");
  const bookClub = groupId("Book club");
  const everyoneHere = () => true;
  const busy = { code: "RuntimeBusy" } as CommandError;

  const given = (groupIdHex: string, commitIdHex: string, at: number): GroupChangeNotDelivered => ({
    groupIdHex,
    commitIdHex,
    queuedIntentIdHex: null,
    intentKind: "update_group_data",
    reason: "not_delivered",
    at,
  });

  async function start() {
    const backend = createFakeBackend();
    const store = createToastStore();
    const warnings: string[] = [];
    store.subscribe(() => {
      const shown = store.active();
      if (shown) warnings.push(`${shown.style}: ${shown.title}: ${shown.duration}`);
    });
    const scope = await unwrap(backend.commands.activateAccountScope(self.accountIdHex));
    return { backend, warnings, scope, notices: createGroupNotices(backend, store) };
  }

  const notDelivered = (commitIdHex: string, accountIdHex = self.accountIdHex): GroupNoticeRaised => ({
    accountIdHex,
    groupIdHex: trip,
    notice: { type: "changeNotDelivered", commitIdHex, intentKind: "invite", reason: "refused" },
  });
  const ofSelf = (notice: GroupNotice): GroupNoticeRaised => ({ accountIdHex: self.accountIdHex, groupIdHex: trip, notice });

  it("shows a change that was not delivered as a warning, once, and acknowledges it", async () => {
    const { backend, warnings, scope, notices } = await start();
    backend.setGroupLifecycle(self.accountIdHex, trip, { notDelivered: [given(trip, "c1", 1)] });
    notices.raise(notDelivered("c1"), scope, everyoneHere);
    notices.raise(notDelivered("c1"), scope, everyoneHere);
    expect(warnings).toEqual(["warning: Invitation not sent: 6"]);
    expect(backend.calls("acknowledgeChangeNotDelivered")[0]).toEqual([scope.scopeId, trip, "c1"]);
    await waitFor(async () =>
      expect(await unwrap(backend.commands.groupChangesNotDelivered(scope.scopeId, trip))).toEqual([]),
    );
  });

  it("acknowledges nothing else, and tells nothing that was not lost or is of an account not signed in", async () => {
    const { backend, warnings, scope, notices } = await start();
    notices.raise(ofSelf(refused()), scope, everyoneHere);
    notices.raise(ofSelf(superseded("invite", "reissued")), scope, everyoneHere);
    notices.raise(notDelivered("c2"), scope, () => false);
    expect(warnings).toEqual(["warning: Invitation not sent: 6"]);
    expect(backend.calls("acknowledgeChangeNotDelivered")).toEqual([]);
  });

  it("tells another account's change, and leaves it to that account's scope to acknowledge without telling again", async () => {
    const { backend, warnings, scope, notices } = await start();
    notices.raise(notDelivered("c3", other.accountIdHex), scope, everyoneHere);
    expect(warnings).toHaveLength(1);
    expect(backend.calls("acknowledgeChangeNotDelivered")).toEqual([]);
    notices.raise(notDelivered("c3", other.accountIdHex), { ...scope, accountIdHex: other.accountIdHex }, everyoneHere);
    expect(warnings).toHaveLength(1);
    expect(backend.calls("acknowledgeChangeNotDelivered")).toEqual([[scope.scopeId, trip, "c3"]]);
  });

  it("tells the newest change given up before anybody listened, once a launch", async () => {
    const { backend, warnings, scope, notices } = await start();
    backend.setGroupLifecycle(self.accountIdHex, trip, { notDelivered: [given(trip, "old", 1)] });
    backend.setGroupLifecycle(self.accountIdHex, bookClub, { notDelivered: [given(bookClub, "new", 2)] });
    await notices.catchUp(scope, everyoneHere);
    expect(warnings).toEqual(["warning: Group details not updated: 6"]);
    expect(backend.calls("acknowledgeChangeNotDelivered")).toEqual([[scope.scopeId, bookClub, "new"]]);

    const reads = backend.calls("groupChangesNotDelivered").length;
    await notices.catchUp(scope, everyoneHere);
    expect(backend.calls("groupChangesNotDelivered")).toHaveLength(reads);
    expect(warnings).toHaveLength(1);
  });

  it("reads again with the next scope when a read failed", async () => {
    const { backend, warnings, scope, notices } = await start();
    backend.setGroupLifecycle(self.accountIdHex, trip, { notDelivered: [given(trip, "c4", 1)] });
    backend.fail("chatListIds", busy);
    await notices.catchUp(scope, everyoneHere);
    expect(warnings).toEqual([]);
    await notices.catchUp(scope, everyoneHere);
    expect(warnings).toEqual(["warning: Group details not updated: 6"]);
  });

  it("asks for a restart for each group whose restore failed, for longer, and once", async () => {
    const { backend, warnings, scope, notices } = await start();
    backend.setQuarantinedGroups(self.accountIdHex, [
      { groupIdHex: trip, reason: "rewindRestoreFailed" },
      { groupIdHex: bookClub, reason: "openMlsLoadFailed" },
    ]);
    await notices.catchUp(scope, everyoneHere);
    await notices.catchUp(scope, everyoneHere);
    expect(warnings).toEqual(["warning: Restart peoples.chat: 8"]);
    expect(backend.calls("acknowledgeChangeNotDelivered")).toEqual([]);
  });

  it("tells nothing once the scope is gone", async () => {
    const { backend, warnings, scope, notices } = await start();
    backend.setGroupLifecycle(self.accountIdHex, trip, { notDelivered: [given(trip, "c5", 1)] });
    await notices.catchUp(scope, everyoneHere, () => false);
    expect(warnings).toEqual([]);
    expect(backend.calls("acknowledgeChangeNotDelivered")).toEqual([]);
  });
});
