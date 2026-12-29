// SPDX-License-Identifier: AGPL-3.0-only
// The group_lifecycle area of the fake, which answers as core/crates/domain/src/api/group_lifecycle.rs does.
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, expectTypeOf, it } from "vitest";
import type { EventPayload, GroupCommitDelivery, GroupRecoveryStatus, GroupRejoinInvitation } from "./backend";
import { unwrap } from "./call";
import { unfilteredQuery } from "./chatListQuery";
import { createFakeBackend, fakePeople } from "./fake";
import { createTauriBackend } from "./tauri";
import { destructiveActionFor, lastAdminResolution } from "../features/groups/lifecycle/leave";

const [ava, bo, cy] = fakePeople;
if (!ava || !bo) throw new Error("the fake knows too few people");
const account = ava.accountIdHex;
const unknown = "ab".repeat(16);

afterEach(() => clearMocks());

async function club(members: string[] = [bo?.accountIdHex ?? ""]) {
  const backend = createFakeBackend();
  const { commands } = backend;
  const { scopeId } = await unwrap(commands.activateAccountScope(account));
  const { created } = await unwrap(commands.createGroup(scopeId, "Club", members, {}));
  if (!created) throw new Error("nothing was created");
  const group = created.groupIdHex;
  const snapshot = () => unwrap(commands.groupConversationSnapshot(scopeId, group));
  const chats = () => unwrap(commands.chatListIds(scopeId, unfilteredQuery("chats")));
  return { backend, commands, scopeId, group, snapshot, chats };
}

const refusal = (code: string) => ({ status: "error", error: { code } });

describe("leaving", () => {
  it("is for a member, once, and not for the last admin", async () => {
    const { commands, scopeId, group, snapshot, chats } = await club();
    expect(await commands.leaveGroup(scopeId, group)).toMatchObject(refusal("WouldRemoveLastAdmin"));
    await unwrap(commands.promoteAdmin(scopeId, group, bo.npub));
    expect((await snapshot()).managementState.canLeave).toBe(true);
    expect((await unwrap(commands.leaveGroup(scopeId, group.toUpperCase()))).acceptDisposition).toBe("published");
    expect((await snapshot()).details.group.selfMembership).toBe("left");
    expect(await chats()).not.toContain(group);
    expect(await commands.leaveGroup(scopeId, group)).toMatchObject(refusal("MemberNotInGroup"));
  });

  it("is not for an admin who is alone, who deletes the chat here instead", async () => {
    const { commands, scopeId, group, snapshot } = await club();
    await unwrap(commands.removeMembers(scopeId, group, [bo.npub]));
    const { details, managementState } = await snapshot();
    expect(details.members).toHaveLength(1);
    expect(managementState).toMatchObject({ isLastAdmin: true, canLeave: false });
    expect(await commands.leaveGroup(scopeId, group)).toMatchObject(refusal("WouldRemoveLastAdmin"));
    const { selfMembership } = details.group;
    const resolution = lastAdminResolution(managementState.memberActions);
    expect(resolution).toBe("deleteLocally");
    expect(destructiveActionFor(selfMembership, managementState, "active", resolution)).toBe("deleteLocally");
  });

  it("is shown while it is pending, and cancelled when it is blocked", async () => {
    const { backend, commands, scopeId, group, snapshot } = await club();
    expect(await commands.cancelLeave(scopeId, group)).toMatchObject(refusal("LeaveNotBlocked"));
    backend.setGroupLifecycle(account, group, { leaveRequestedAtMs: 7 });
    expect(await commands.leaveGroup(scopeId, group)).toMatchObject(refusal("LeaveAlreadyRequested"));
    expect(await commands.cancelLeave(scopeId, group)).toMatchObject(refusal("LeaveNotBlocked"));
    backend.setGroupLifecycle(account, group, { leaveBlocked: true });
    expect((await snapshot()).managementState).toMatchObject({
      canLeave: false,
      leaveRequestPending: true,
      leaveRequestedAtMs: 7,
      leaveBlocked: true,
      canCancelLeave: true,
    });
    const row = async () => (await unwrap(commands.presentedChatListRow(scopeId, group)))?.row;
    expect(await row()).toMatchObject({ leaveRequestPending: true, leaveBlocked: true });
    await unwrap(commands.cancelLeave(scopeId, group));
    expect((await snapshot()).managementState).toMatchObject({ leaveRequestPending: false, canCancelLeave: false });
    expect(await row()).toMatchObject({ leaveRequestPending: false, selfMembership: "member" });
  });
});

describe("removing from this device", () => {
  it("deletes", async () => {
    const { commands, scopeId, group, chats } = await club();
    expect(await chats()).toContain(group);
    expect(await unwrap(commands.deleteGroupLocal(scopeId, group))).toBe(true);
    expect(await chats()).not.toContain(group);
    expect(await unwrap(commands.deleteGroupLocal(scopeId, group))).toBe(false);
  });

  it("forgets", async () => {
    const { commands, scopeId, group, chats } = await club();
    expect(await unwrap(commands.forgetGroupLocal(scopeId, group))).toBe(true);
    expect(await chats()).not.toContain(group);
    expect(await unwrap(commands.forgetGroupLocal(scopeId, group))).toBe(false);
    expect(await commands.forgetGroupLocal(scopeId, unknown)).toMatchObject(refusal("UnknownGroup"));
    expect(await commands.groupConversationSnapshot(scopeId, group)).toMatchObject(refusal("UnknownGroup"));
  });
});

describe("ending", () => {
  it("is asked for by an admin, in two steps, and shows until it is over", async () => {
    const { backend, commands, scopeId, group, snapshot } = await club();
    expect(await commands.disbandGroup(scopeId, group)).toMatchObject(refusal("DisbandingNotEnabled"));
    const enabled = await unwrap(commands.enableGroupDisbanding(scopeId, group));
    expect(enabled.managementState).toMatchObject({ disbandingEnabled: true, canDisband: true });
    expect((await unwrap(commands.disbandGroup(scopeId, group))).type).toBe("pending");
    expect((await snapshot()).managementState).toMatchObject({ disbanding: true, canLeave: false, canInvite: false });
    expect(await commands.disbandGroup(scopeId, group)).toMatchObject(refusal("GroupDisbanding"));
    backend.setGroupLifecycle(account, group, { disbanding: false, disbanded: true, disbandRequest: null });
    expect((await snapshot()).managementState.lifecycleState).toBe("disbanded");
    const row = await unwrap(commands.presentedChatListRow(scopeId, group));
    expect(row?.row.lifecycleState).toBe("disbanded");
  });

  it("is refused to a member, and held back by others' apps", async () => {
    const { backend, commands, scopeId, group } = await club();
    backend.setGroupLifecycle(account, group, { disbandingBlockers: [bo.accountIdHex] });
    expect(await commands.enableGroupDisbanding(scopeId, group)).toEqual({
      status: "error",
      error: { code: "DisbandingUnsupportedMembers", groupIdHex: group, memberIdsHex: [bo.accountIdHex] },
    });
    await unwrap(commands.promoteAdmin(scopeId, group, bo.npub));
    await unwrap(commands.selfDemoteAdmin(scopeId, group));
    expect(await commands.enableGroupDisbanding(scopeId, group)).toMatchObject(refusal("NotGroupAdmin"));
    expect(await commands.disbandGroup(scopeId, group)).toMatchObject(refusal("NotGroupAdmin"));
  });

  it("keeps a failure until it is read", async () => {
    const { backend, commands, scopeId, group, snapshot } = await club();
    expect(await unwrap(commands.acknowledgeDisbandFailure(scopeId, group))).toBe(false);
    const failed = { type: "failed" as const, requestedAtMs: 1, reason: "noLongerAdmin" as const };
    backend.setGroupLifecycle(account, group, { disbandRequest: failed });
    expect((await snapshot()).managementState.disbandRequest).toEqual(failed);
    expect(await unwrap(commands.acknowledgeDisbandFailure(scopeId, group))).toBe(true);
    expect((await snapshot()).managementState.disbandRequest).toBeNull();
  });
});

describe("changes that did not arrive", () => {
  const delivery = (group: string, owed: string[]): GroupCommitDelivery => ({
    groupIdHex: group,
    owedRelayUrls: owed,
    relayCount: 2,
    since: 7,
    refusedRelays: [{ relayUrl: "wss://b.example", cause: "tooLarge", sizeClass: null }],
  });

  it("are acknowledged", async () => {
    const { backend, commands, scopeId, group } = await club();
    expect(await unwrap(commands.acknowledgeGroupCatchingUp(scopeId, group))).toBe(false);
    expect(await unwrap(commands.acknowledgeGroupCommitUndelivered(scopeId, group))).toBe(false);
    expect(await unwrap(commands.groupCommitDelivery(scopeId, group))).toBeNull();
    backend.setGroupLifecycle(account, group, { catchingUp: true, delivery: delivery(group, ["wss://a.example"]) });
    expect(await unwrap(commands.acknowledgeGroupCatchingUp(scopeId, group))).toBe(true);
    expect((await unwrap(commands.groupCommitDelivery(scopeId, group)))?.refusedRelays).toHaveLength(1);
    expect(await unwrap(commands.acknowledgeGroupCommitUndelivered(scopeId, group))).toBe(true);
    // What is owed goes on being sent.
    expect(await unwrap(commands.groupCommitDelivery(scopeId, group))).toMatchObject({
      owedRelayUrls: ["wss://a.example"],
      refusedRelays: [],
    });
    backend.setGroupLifecycle(account, group, { delivery: delivery(group, []) });
    await unwrap(commands.acknowledgeGroupCommitUndelivered(scopeId, group));
    expect(await unwrap(commands.groupCommitDelivery(scopeId, group))).toBeNull();
  });

  describe("refuse a change of the group, as MDK does", () => {
    /** Every change of a group MDK refuses this way, each with what it needs to be allowed. */
    const changes = (commands: Awaited<ReturnType<typeof club>>["commands"], scopeId: string, group: string) => ({
      inviteMembers: () => commands.inviteMembers(scopeId, group, [cy?.npub ?? ""], []),
      removeMembers: () => commands.removeMembers(scopeId, group, [bo.npub]),
      promoteAdmin: () => commands.promoteAdmin(scopeId, group, bo.npub),
      selfDemoteAdmin: () => commands.selfDemoteAdmin(scopeId, group),
      updateGroupProfile: () => commands.updateGroupProfile(scopeId, group, "Choir", null),
      updateGroupImage: () => commands.updateGroupImage(scopeId, group, "AAAA", "image/png"),
      clearGroupImage: () => commands.clearGroupImage(scopeId, group),
      updateGroupAvatarUrl: () => commands.updateGroupAvatarUrl(scopeId, group, "https://example.com/a.png", null, null),
      updateMessageRetention: () => commands.updateMessageRetention(scopeId, group, 30),
      enableGroupDisbanding: () => commands.enableGroupDisbanding(scopeId, group),
    });

    it.each(["inviteMembers", "removeMembers", "promoteAdmin", "selfDemoteAdmin", "updateGroupProfile", "updateGroupImage", "clearGroupImage", "updateGroupAvatarUrl", "updateMessageRetention", "enableGroupDisbanding"] as const)(
      "%s while the group catches up, until the user accepts it once",
      async (name) => {
        const others = name === "inviteMembers" ? [bo.accountIdHex] : [bo.accountIdHex, cy?.accountIdHex ?? ""];
        const { backend, commands, scopeId, group } = await club(others);
        // Another admin, so that stepping down is allowed.
        if (name === "selfDemoteAdmin") await unwrap(commands.promoteAdmin(scopeId, group, bo.npub));
        backend.setGroupLifecycle(account, group, { catchingUp: true });
        const change = changes(commands, scopeId, group)[name];
        expect(await change()).toEqual({ status: "error", error: { code: "GroupCatchingUp", groupIdHex: group } });
        expect(await unwrap(commands.acknowledgeGroupCatchingUp(scopeId, group))).toBe(true);
        expect((await change()).status).toBe("ok");
      },
    );

    it("not a leave, nor who is no admin", async () => {
      const { backend, commands, scopeId, group } = await club();
      await unwrap(commands.promoteAdmin(scopeId, group, bo.npub));
      await unwrap(commands.selfDemoteAdmin(scopeId, group));
      backend.setGroupLifecycle(account, group, { catchingUp: true });
      expect(await commands.updateGroupProfile(scopeId, group, "Choir", null)).toMatchObject(refusal("NotGroupAdmin"));
      expect((await commands.leaveGroup(scopeId, group)).status).toBe("ok");
    });

    it("once for each acknowledgement, also when the attempt fails", async () => {
      const { backend, commands, scopeId, group } = await club();
      backend.setGroupLifecycle(account, group, { catchingUp: true });
      const rename = () => commands.updateGroupProfile(scopeId, group, "Choir", null);
      await unwrap(commands.acknowledgeGroupCatchingUp(scopeId, group));
      expect((await rename()).status).toBe("ok");
      expect(await rename()).toMatchObject(refusal("GroupCatchingUp"));
      // Admitted, and refused for another reason: the admission is spent.
      await unwrap(commands.acknowledgeGroupCatchingUp(scopeId, group));
      expect(await commands.removeMembers(scopeId, group, [account])).toMatchObject(refusal("AdminCannotSelfRemove"));
      expect(await rename()).toMatchObject(refusal("GroupCatchingUp"));
      backend.setGroupLifecycle(account, group, { catchingUp: false });
      expect((await rename()).status).toBe("ok");
    });

    it("while the last change is refused by a relay, or owed to one for two minutes", async () => {
      const { backend, commands, scopeId, group } = await club();
      const rename = () => commands.updateGroupProfile(scopeId, group, "Choir", null);
      const now = Math.floor(Date.now() / 1000);
      backend.setGroupLifecycle(account, group, { delivery: { ...delivery(group, ["wss://a.example"]), refusedRelays: [], since: now } });
      expect((await rename()).status).toBe("ok");
      backend.setGroupLifecycle(account, group, { delivery: { ...delivery(group, ["wss://a.example"]), refusedRelays: [], since: now - 121 } });
      expect(await rename()).toMatchObject(refusal("GroupCommitUndelivered"));
      backend.setGroupLifecycle(account, group, { delivery: delivery(group, []) });
      expect(await rename()).toMatchObject(refusal("GroupCommitUndelivered"));
      await unwrap(commands.acknowledgeGroupCommitUndelivered(scopeId, group));
      expect((await rename()).status).toBe("ok");
    });

    it("asks for each of the two in turn", async () => {
      const { backend, commands, scopeId, group } = await club();
      backend.setGroupLifecycle(account, group, { catchingUp: true, delivery: delivery(group, []) });
      const rename = () => commands.updateGroupProfile(scopeId, group, "Choir", null);
      expect(await rename()).toMatchObject(refusal("GroupCatchingUp"));
      await unwrap(commands.acknowledgeGroupCatchingUp(scopeId, group));
      expect(await rename()).toMatchObject(refusal("GroupCommitUndelivered"));
      await unwrap(commands.acknowledgeGroupCommitUndelivered(scopeId, group));
      expect((await rename()).status).toBe("ok");
    });
  });

  it("stay until each was seen", async () => {
    const { backend, commands, scopeId, group } = await club();
    expect(await unwrap(commands.groupPendingCommit(scopeId, group))).toBeNull();
    const change = (commitIdHex: string) => ({
      groupIdHex: group,
      commitIdHex,
      queuedIntentIdHex: null,
      intentKind: "invite",
      reason: "refused",
      at: 7,
    });
    backend.setGroupLifecycle(account, group, { notDelivered: [change("01"), change("02")] });
    expect(await unwrap(commands.acknowledgeChangeNotDelivered(scopeId, group, "03"))).toBe(false);
    expect(await unwrap(commands.acknowledgeChangeNotDelivered(scopeId, group, "01"))).toBe(true);
    expect(await unwrap(commands.groupChangesNotDelivered(scopeId, group))).toEqual([change("02")]);
  });
});

describe("recovering", () => {
  const offer: GroupRejoinInvitation = {
    welcomeIdHex: "cd",
    welcomerAccountIdHex: bo.accountIdHex,
    epoch: "9",
    localStateToken: "01".repeat(32),
  };

  async function offered() {
    const kit = await club();
    const recovery = {
      automaticRecoveryFailed: true,
      pendingReinvites: 0,
      failedReinvites: 0,
      rejoinInvitations: [offer],
      historyMayBeIncomplete: false,
      historyNoticeIds: [],
    };
    kit.backend.setGroupLifecycle(account, kit.group, { recovery });
    return kit;
  }

  it("takes an offer exactly as it was shown", async () => {
    const { commands, scopeId, group } = await offered();
    const other = "02".repeat(32);
    expect((await commands.confirmGroupRejoin(scopeId, "cd", other)).status).toBe("error");
    expect((await commands.confirmGroupRejoin(scopeId, "ef", offer.localStateToken)).status).toBe("error");
    expect(await commands.confirmGroupRejoin(scopeId, "zz", other)).toMatchObject(refusal("InvalidHex"));
    expect(await commands.confirmGroupRejoin(scopeId, "cd", "01")).toMatchObject(refusal("InvalidHex"));
    const status = await unwrap(commands.confirmGroupRejoin(scopeId, "cd", offer.localStateToken));
    expect(status).toMatchObject({ groupIdHex: group, automaticRecoveryFailed: false, rejoinInvitations: [] });
    expect(await unwrap(commands.groupRecoveryStatus(scopeId, group))).toEqual(status);
  });

  it("declines one", async () => {
    const { commands, scopeId, group } = await offered();
    expect(await commands.declineGroupRejoin(scopeId, "zz")).toMatchObject(refusal("InvalidHex"));
    await unwrap(commands.declineGroupRejoin(scopeId, "cd"));
    expect(await unwrap(commands.groupRecoveryStatus(scopeId, group))).toMatchObject({
      automaticRecoveryFailed: true,
      rejoinInvitations: [],
    });
    expect((await commands.declineGroupRejoin(scopeId, "cd")).status).toBe("error");
  });

  it("syncs again after a retry, and says that the state changed", async () => {
    const { backend, commands, scopeId, group, snapshot } = await club();
    const updated: EventPayload<"groupStateUpdated">[] = [];
    await backend.listen("groupStateUpdated", (event) => updated.push(event));
    backend.setGroupLifecycle(account, group, { convergenceParked: true });
    expect((await snapshot()).details.mlsState.convergenceParked).toBe(true);
    await unwrap(commands.retryGroupConvergence(scopeId, group));
    expect((await snapshot()).details.mlsState.convergenceParked).toBe(false);
    expect(updated).toEqual(Array(2).fill({ accountIdHex: account, groupIdHex: group }));
  });

  it("opens a group again that could not be opened, or not yet", async () => {
    const { backend, commands, scopeId } = await club();
    expect(await unwrap(commands.quarantinedGroups(scopeId))).toEqual([]);
    const [bad, good] = ["01".repeat(16), "02".repeat(16)];
    backend.setQuarantinedGroups(account, [
      { groupIdHex: bad, reason: "openMlsLoadFailed" },
      { groupIdHex: good, reason: "groupRecordLoadFailed", recovers: true },
    ]);
    expect(await unwrap(commands.retryHydrateQuarantinedGroup(scopeId, bad))).toBe(false);
    expect(await unwrap(commands.retryHydrateQuarantinedGroup(scopeId, good))).toBe(true);
    expect(await unwrap(commands.quarantinedGroups(scopeId))).toEqual([{ groupIdHex: bad, reason: "openMlsLoadFailed" }]);
    expect(await commands.retryHydrateQuarantinedGroup(scopeId, good)).toMatchObject(refusal("UnknownGroup"));
  });
});

describe("every command", () => {
  it("is for the account that asked, and only a request brings a suspended runtime back", async () => {
    const { backend, commands, scopeId, group } = await club();
    const reads = () => [
      commands.groupCommitDelivery(scopeId, group),
      commands.groupChangesNotDelivered(scopeId, group),
      commands.groupPendingCommit(scopeId, group),
      commands.groupRecoveryStatus(scopeId, group),
      commands.quarantinedGroups(scopeId),
    ];
    backend.setRuntimePhase("suspended");
    for (const answer of await Promise.all(reads())) expect(answer).toMatchObject(refusal("runtimeUnavailable"));
    expect(await commands.acknowledgeGroupCatchingUp(scopeId, group)).toEqual({ status: "ok", data: false });
    backend.setRuntimePhase("running");
    await commands.deactivateAccountScope();
    const requests = [commands.leaveGroup(scopeId, group), commands.forgetGroupLocal(scopeId, group)];
    for (const answer of await Promise.all([...reads(), ...requests])) {
      expect(answer).toMatchObject(refusal("scopeClosed"));
    }
  });

  it("checks the group's id", async () => {
    const { commands, scopeId } = await club();
    expect(await commands.leaveGroup(scopeId, "zz")).toMatchObject(refusal("InvalidHex"));
    expect(await commands.leaveGroup(scopeId, unknown)).toMatchObject(refusal("UnknownGroup"));
    expect(await commands.groupRecoveryStatus(scopeId, unknown)).toMatchObject(refusal("UnknownGroup"));
  });

  it("sends what Rust expects", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return null;
    });
    const { commands } = createTauriBackend();
    const at = { scopeId: "1", groupIdHex: "ab" };
    await commands.leaveGroup("1", "ab");
    await commands.cancelLeave("1", "ab");
    await commands.forgetGroupLocal("1", "ab");
    await commands.deleteGroupLocal("1", "ab");
    await commands.enableGroupDisbanding("1", "ab");
    await commands.disbandGroup("1", "ab");
    await commands.acknowledgeDisbandFailure("1", "ab");
    await commands.acknowledgeGroupCatchingUp("1", "ab");
    await commands.acknowledgeGroupCommitUndelivered("1", "ab");
    await commands.groupCommitDelivery("1", "ab");
    await commands.groupChangesNotDelivered("1", "ab");
    await commands.groupPendingCommit("1", "ab");
    await commands.acknowledgeChangeNotDelivered("1", "ab", "cd");
    await commands.groupRecoveryStatus("1", "ab");
    await commands.confirmGroupRejoin("1", "cd", "ef");
    await commands.declineGroupRejoin("1", "cd");
    await commands.quarantinedGroups("1");
    await commands.retryHydrateQuarantinedGroup("1", "ab");
    expect(calls).toEqual([
      ["leave_group", at],
      ["cancel_leave", at],
      ["forget_group_local", at],
      ["delete_group_local", at],
      ["enable_group_disbanding", at],
      ["disband_group", at],
      ["acknowledge_disband_failure", at],
      ["acknowledge_group_catching_up", at],
      ["acknowledge_group_commit_undelivered", at],
      ["group_commit_delivery", at],
      ["group_changes_not_delivered", at],
      ["group_pending_commit", at],
      ["acknowledge_change_not_delivered", { ...at, commitIdHex: "cd" }],
      ["group_recovery_status", at],
      ["confirm_group_rejoin", { scopeId: "1", welcomeIdHex: "cd", localStateToken: "ef" }],
      ["decline_group_rejoin", { scopeId: "1", welcomeIdHex: "cd" }],
      ["quarantined_groups", { scopeId: "1" }],
      ["retry_hydrate_quarantined_group", at],
    ]);
  });

  it("keeps large numbers as text", () => {
    expectTypeOf<GroupRecoveryStatus["rejoinInvitations"][number]["epoch"]>().toEqualTypeOf<string>();
  });
});
