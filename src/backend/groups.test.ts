// SPDX-License-Identifier: AGPL-3.0-only
// The groups area of the fake, which answers as core/crates/domain/src/api/groups.rs does.
import { describe, expect, expectTypeOf, it } from "vitest";
import type { CreateGroupOptions, GroupConversationSnapshot, MemberResolutionStatus, SendSummary } from "./backend";
import { unwrap } from "./call";
import { followChatList } from "./chatList";
import { unfilteredQuery } from "./chatListQuery";
import { createFakeBackend, type FakeBackend, fakePeople } from "./fake";

const [ava, bo, cleo, dani, eli] = fakePeople;
if (!ava || !bo || !cleo || !dani || !eli) throw new Error("the fake knows too few people");

async function active() {
  const backend = createFakeBackend();
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(ava?.accountIdHex ?? ""));
  return { backend, scopeId };
}

const create = (backend: FakeBackend, scopeId: string, members: string[], options: Partial<CreateGroupOptions> = {}) =>
  unwrap(backend.commands.createGroup(scopeId, "Club", members, options));

async function club(members: string[]) {
  const { backend, scopeId } = await active();
  const { created } = await create(backend, scopeId, members);
  if (!created) throw new Error("nothing was created");
  return { backend, commands: backend.commands, scopeId, group: created.groupIdHex };
}

/** The group of the account's chats with that name. */
async function seeded(title: string) {
  const { backend, scopeId } = await active();
  const ids = await unwrap(backend.commands.chatListIds(scopeId, unfilteredQuery("chats")));
  for (const group of ids) {
    const row = await unwrap(backend.commands.presentedChatListRow(scopeId, group));
    if (row?.row.title === title) return { backend, commands: backend.commands, scopeId, group };
  }
  throw new Error("there is no such chat");
}

const refusal = (code: string) => ({ status: "error", error: { code } });

describe("creating a group", () => {
  it("adds those who can be added and says what became of everybody", async () => {
    const { backend, scopeId } = await active();
    const result = await create(backend, scopeId, [eli.npub, bo.accountIdHex, `nostr:${bo.npub}`], {
      description: "About",
      disappearingMessageSecs: 3600,
    });
    expect(result.memberOutcomes).toEqual([
      { accountIdHex: eli.accountIdHex, status: "missingKeyPackage", selectedDeviceCount: 0 },
      { accountIdHex: bo.accountIdHex, status: "selected", selectedDeviceCount: 1 },
    ]);
    const group = result.created?.groupIdHex ?? "";
    expect(result.created?.chatListRow).toMatchObject({ groupIdHex: group, groupName: "Club", title: "Club" });
    const { details, managementState } = await unwrap(backend.commands.groupConversationSnapshot(scopeId, group));
    expect(details.group).toMatchObject({ name: "Club", description: "About", disappearingMessageSecs: 3600 });
    expect(details.members.map((member) => member.memberIdHex)).toEqual([ava.accountIdHex, bo.accountIdHex]);
    expect(managementState).toMatchObject({ isSelfAdmin: true, isLastAdmin: true, canInvite: true });
    expect(await unwrap(backend.commands.pendingWelcomeDeliveries(scopeId))).toEqual([]);
  });

  it("creates nothing when nobody can be added, and an own group without people", async () => {
    const { backend, scopeId } = await active();
    backend.setMemberStatus(bo.accountIdHex, "incomplete");
    const none = await create(backend, scopeId, [bo.accountIdHex, eli.accountIdHex]);
    expect(none.created).toBeNull();
    expect(none.memberOutcomes.map(({ status }) => status)).toEqual(["incomplete", "missingKeyPackage"]);
    expect((await create(backend, scopeId, [])).created).not.toBeNull();
    const refused = await backend.commands.createGroup(scopeId, "Club", ["nobody"], {});
    expect(refused).toMatchObject(refusal("InvalidIdentity"));
    const image = { data: "not base64!", mediaType: "image/png", sourceUrl: null, dim: null, thumbhash: null };
    const badImage = await backend.commands.createGroup(scopeId, "Club", [], { initialImage: image });
    expect(badImage).toMatchObject(refusal("InvalidMediaReference"));
  });

  it("puts the group in the chat list and in a conversation", async () => {
    const { backend, scopeId } = await active();
    let first = "";
    const list = followChatList(backend, scopeId, unfilteredQuery("chats"), {
      onChange: ({ rows }) => {
        first = rows.find(({ row }) => !row.pinned)?.row.title ?? "";
      },
      onError: () => {},
    });
    const { created } = await create(backend, scopeId, [bo.accountIdHex]);
    await expect.poll(() => first).toBe("Club");
    await unwrap(backend.commands.updateGroupProfile(scopeId, created?.groupIdHex ?? "", "Choir practice", null));
    await expect.poll(() => first).toBe("Choir practice");
    list.stop();
    const opened = await backend.commands.openConversationWindow(
      scopeId,
      created?.groupIdHex ?? "",
      { type: "automatic" },
      null,
      1000,
      backend.channel(() => {}),
    );
    expect(opened).toMatchObject({ status: "ok", data: { snapshot: { order: [] } } });
  });

  it("looks people up ahead", async () => {
    const { backend, scopeId } = await active();
    const members = [bo.accountIdHex, bo.npub, eli.npub];
    expect(await unwrap(backend.commands.prewarmGroupMemberKeyPackages(scopeId, members))).toEqual({
      requestedMembers: 3,
      uniqueMembers: 2,
      reusedMembers: 0,
      networkResolvedMembers: 1,
    });
  });
});

describe("reading a group", () => {
  it("gives the same members everywhere", async () => {
    const { commands, scopeId, group } = await club([bo.accountIdHex, cleo.accountIdHex]);
    const { details } = await unwrap(commands.groupConversationSnapshot(scopeId, ` ${group.toUpperCase()} `));
    const roster = await unwrap(commands.groupRoster(scopeId, group));
    expect(roster.members).toEqual(details.members);
    expect(roster).toMatchObject({ memberCount: 3, epoch: "1", selfMembership: "member" });
    expect(details.members[1]).toMatchObject({ npub: bo.npub, displayName: "Bo Marsh", isSelf: false, isAdmin: false });
    const [ids] = await unwrap(commands.groupMemberIdsPage(scopeId, [group]));
    expect(ids).toEqual({
      groupIdHex: group,
      memberIdsHex: [ava.accountIdHex, bo.accountIdHex, cleo.accountIdHex],
      adminIdsHex: [ava.accountIdHex],
    });
  });

  it("refuses groups that are not there, bad ids and pages that are too long", async () => {
    const { backend, scopeId } = await active();
    const { commands } = backend;
    const unknown = "ab".repeat(16);
    expect(await commands.groupRoster(scopeId, unknown)).toMatchObject(refusal("UnknownGroup"));
    expect(await commands.groupRoster(scopeId, "nothex")).toMatchObject(refusal("InvalidHex"));
    expect(await commands.groupMemberIdsPage(scopeId, [unknown])).toMatchObject(refusal("UnknownGroup"));
    expect(await commands.groupMemberIdsPage(scopeId, Array(101).fill(unknown))).toEqual({
      status: "error",
      error: { code: "InvalidGroupMembershipPage", maxGroups: 100 },
    });
  });

  it("needs the active scope and an open runtime", async () => {
    const { backend, scopeId } = await active();
    const { commands } = backend;
    backend.setRuntimePhase("suspended");
    expect(await commands.pendingWelcomeDeliveries(scopeId)).toMatchObject(refusal("runtimeUnavailable"));
    // What the user asks for brings it back.
    expect(await commands.createGroup(scopeId, "Club", [], {})).toMatchObject({ status: "ok" });
    backend.setRuntimePhase("running");
    await commands.deactivateAccountScope();
    expect(await commands.createGroup(scopeId, "Club", [], {})).toMatchObject(refusal("scopeClosed"));
  });
});

describe("members and admins", () => {
  it("are invited, made admins and removed", async () => {
    const { commands, scopeId, group } = await club([]);
    const nobody = await unwrap(commands.inviteMembers(scopeId, group, [eli.npub], []));
    expect(nobody.invite.summary).toBeNull();
    expect(nobody.details.members).toHaveLength(1);

    const invited = await unwrap(
      commands.inviteMembers(scopeId, group, [bo.npub, eli.npub, cleo.npub], [bo.npub, eli.npub]),
    );
    expect(invited.invite.summary?.acceptDisposition).toBe("published");
    expect(invited.invite.memberOutcomes.map(({ status }) => status)).toEqual(["selected", "missingKeyPackage", "selected"]);
    expect(invited.details.group.admins).toEqual([ava.accountIdHex, bo.accountIdHex]);
    // Who is in it already has no device to add: refused, as MDK does.
    expect(await commands.inviteMembers(scopeId, group, [bo.npub], [])).toMatchObject(refusal("Runtime"));

    expect(await commands.promoteAdmin(scopeId, group, bo.npub)).toMatchObject(refusal("AlreadyAdmin"));
    expect(await commands.promoteAdmin(scopeId, group, dani.npub)).toMatchObject(refusal("MemberNotInGroup"));
    expect(await commands.promoteAdmin(scopeId, group, "nobody")).toMatchObject(refusal("InvalidIdentity"));
    expect(await commands.demoteAdmin(scopeId, group, cleo.npub)).toMatchObject(refusal("NotAdmin"));
    expect(await commands.removeMembers(scopeId, group, [ava.npub])).toMatchObject(refusal("AdminCannotSelfRemove"));
    const promoted = await unwrap(commands.promoteAdmin(scopeId, group, cleo.npub));
    expect(promoted.details.group.admins).toContain(cleo.accountIdHex);
    const demoted = await unwrap(commands.demoteAdmin(scopeId, group, cleo.npub));
    expect(demoted.managementState.memberActions[2]).toMatchObject({ canPromote: true, canDemote: false });
    const removed = await unwrap(commands.removeMembers(scopeId, group, [cleo.npub]));
    expect(removed.details.members.map((member) => member.memberIdHex)).not.toContain(cleo.accountIdHex);

    const down = await unwrap(commands.selfDemoteAdmin(scopeId, group));
    expect(down.managementState).toMatchObject({ isSelfAdmin: false, canInvite: false });
    for (const answer of [
      await commands.inviteMembers(scopeId, group, [cleo.npub], []),
      await commands.removeMembers(scopeId, group, [bo.npub]),
      await commands.promoteAdmin(scopeId, group, bo.npub),
      await commands.demoteAdmin(scopeId, group, bo.npub),
      await commands.updateGroupProfile(scopeId, group, "Mine", null),
    ]) {
      expect(answer).toMatchObject(refusal("NotGroupAdmin"));
    }
    expect(await commands.selfDemoteAdmin(scopeId, group)).toMatchObject(refusal("NotAdmin"));
  });

  it("keep one admin", async () => {
    const { commands, scopeId, group } = await club([bo.accountIdHex]);
    expect(await commands.selfDemoteAdmin(scopeId, group)).toMatchObject(refusal("WouldRemoveLastAdmin"));
    expect(await commands.demoteAdmin(scopeId, group, ava.npub)).toMatchObject(refusal("WouldRemoveLastAdmin"));
  });
});

describe("the group's profile", () => {
  it("changes the name and the description apart", async () => {
    const { commands, scopeId, group } = await club([bo.accountIdHex]);
    const record = async () => (await unwrap(commands.groupConversationSnapshot(scopeId, group))).details.group;
    await unwrap(commands.updateGroupProfile(scopeId, group, "Choir", null));
    await unwrap(commands.updateGroupProfile(scopeId, group, null, "We sing"));
    expect(await record()).toMatchObject({ name: "Choir", description: "We sing" });
    await unwrap(commands.updateGroupProfile(scopeId, group, "", ""));
    expect(await record()).toMatchObject({ name: "", description: "" });
    expect((await unwrap(commands.presentedChatListRow(scopeId, group)))?.row.title).toBe("Bo Marsh");
  });

  it("has a picture, or one at an address", async () => {
    const { commands, scopeId, group } = await club([]);
    const record = async () => (await unwrap(commands.groupConversationSnapshot(scopeId, group))).details.group;
    for (const bad of ["", "not base64!"]) {
      const refused = await commands.updateGroupImage(scopeId, group, bad, "image/png");
      expect(refused, bad).toMatchObject(refusal("InvalidMediaReference"));
    }
    await unwrap(commands.updateGroupImage(scopeId, group, "AAAA", "image/png"));
    expect((await record()).imageHashHex).not.toBeNull();
    await unwrap(commands.clearGroupImage(scopeId, group));
    expect((await record()).imageHashHex).toBeNull();

    const url = "https://pictures.example/a.png";
    await unwrap(commands.updateGroupAvatarUrl(scopeId, group, url, null, null));
    expect((await record()).avatarUrl).toBe(url);
    const refused = await commands.updateGroupAvatarUrl(scopeId, group, "http://pictures.example/a.png", null, null);
    expect(refused.status).toBe("error");
    await unwrap(commands.updateGroupAvatarUrl(scopeId, group, null, null, null));
    expect((await record()).avatarUrl).toBeNull();
  });
});

describe("an invitation", () => {
  it("is accepted once", async () => {
    const { commands, scopeId, group } = await seeded("Choir");
    const before = await unwrap(commands.groupConversationSnapshot(scopeId, group));
    expect(before.details.group).toMatchObject({ pendingConfirmation: true, welcomerAccountIdHex: bo.accountIdHex });
    expect(before.managementState.canLeave).toBe(false);
    expect((await unwrap(commands.acceptGroupInvite(scopeId, group))).pendingConfirmation).toBe(false);
    const row = await unwrap(commands.presentedChatListRow(scopeId, group));
    expect(row?.row.pendingConfirmation).toBe(false);
    expect(row?.preview).toEqual({ type: "empty" });
    expect(await commands.acceptGroupInvite(scopeId, group)).toMatchObject(refusal("GroupInviteNotPending"));
  });

  it("is declined, which leaves the group", async () => {
    const { commands, scopeId, group } = await seeded("Choir");
    const declined = await unwrap(commands.declineGroupInvite(scopeId, group));
    expect(declined.group).toMatchObject({ archived: true, pendingConfirmation: false });
    expect(await commands.acceptGroupInvite(scopeId, group)).toMatchObject(refusal("GroupInviteNotPending"));
    expect(await commands.declineGroupInvite(scopeId, group)).toMatchObject(refusal("LeaveAlreadyRequested"));
    const after = await unwrap(commands.groupConversationSnapshot(scopeId, group));
    expect(after.details.group.selfMembership).toBe("left");
    expect(await unwrap(commands.chatListIds(scopeId, unfilteredQuery("left")))).toContain(group);
  });
});

describe("a direct chat", () => {
  it("is started once", async () => {
    const { backend, scopeId } = await active();
    const { commands } = backend;
    const existing = await unwrap(commands.existingDirectConversation(scopeId, bo.npub));
    expect(existing).toMatchObject({ reusable: true, selfMembership: "member" });
    expect(await unwrap(commands.startDirectConversation(scopeId, bo.npub, 60))).toBe(existing?.groupIdHex);

    expect(await unwrap(commands.existingDirectConversation(scopeId, dani.npub))).toBeNull();
    const direct = await unwrap(commands.startDirectConversation(scopeId, dani.npub, 60));
    expect(await unwrap(commands.startDirectConversation(scopeId, dani.accountIdHex, 0))).toBe(direct);
    const { group } = (await unwrap(commands.groupConversationSnapshot(scopeId, direct))).details;
    expect(group).toMatchObject({ name: "", disappearingMessageSecs: 60 });
    expect(group.admins).toHaveLength(2);
    const row = await unwrap(commands.presentedChatListRow(scopeId, direct));
    expect(row?.row).toMatchObject({ title: "Dani Roe", conversationKind: "direct" });
  });

  it.each<[MemberResolutionStatus, object]>([
    ["missingKeyPackage", { code: "MissingKeyPackage", reason: "notFound" }],
    ["obsoleteKeyPackage", { code: "MissingKeyPackage", reason: "obsoleteOnly" }],
    ["invalidKeyPackage", { code: "InvalidKeyPackageEvent" }],
    ["incompatibleKeyPackage", { code: "InvalidKeyPackageEvent" }],
    ["missingInboxRoute", { code: "MissingMemberInboxRoute" }],
    ["incomplete", { code: "DirectoryLookupIncomplete" }],
  ])("is not started with somebody who is %s", async (status, error) => {
    const { backend, scopeId } = await active();
    backend.setMemberStatus(dani.accountIdHex, status);
    const refused = await backend.commands.startDirectConversation(scopeId, dani.npub, 0);
    expect(refused).toMatchObject({ status: "error", error });
    expect(await unwrap(backend.commands.existingDirectConversation(scopeId, dani.npub))).toBeNull();
  });
});

describe("the types", () => {
  it("keep large numbers as text and say what a change became", () => {
    expectTypeOf<GroupConversationSnapshot["details"]["mlsState"]["epoch"]>().toEqualTypeOf<string>();
    expectTypeOf<SendSummary["acceptDisposition"]>().toEqualTypeOf<
      "published" | "acceptedPending" | "completionUnknown"
    >();
  });
});
