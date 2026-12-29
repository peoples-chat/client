// SPDX-License-Identifier: AGPL-3.0-only
// The refusals are those of core/crates/domain/src/chats/groups/lifecycle/rules.rs, and of MDK where it decides.
import type { DisbandRequest, GroupMutationResult, OpenCommandResult, SendSummary } from "../../backend";
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import { type FakeGroup, type FakeGroupLifecycle, managementOf, snapshotOf } from "../groups";
import { refused, scopedCommands } from "../scoped";
import { parsed, published } from "./groups";

const invalidHex = (details: string) => fail({ code: "InvalidHex", details });
const isHex = (text: string) => /^([0-9a-f]{2})*$/i.test(text);

export const group_lifecycle = ((context: FakeContext) => {
  const { accounts, groups: state } = context;
  const { inScope } = scopedCommands(context);
  /** Groups that were forgotten. Only a new invitation brings one back, which the fake has none of. */
  const forgotten = new Set<string>();

  function inGroup<Data>(
    scopeId: string,
    groupIdHex: string,
    userAction: boolean,
    work: (group: FakeGroup, accountIdHex: string) => OpenCommandResult<Data>,
  ): OpenCommandResult<Data> {
    const id = parsed(groupIdHex);
    if (typeof id !== "string") return refused(id);
    return inScope(scopeId, userAction, (accountIdHex) => {
      const group = state.of(accountIdHex).find((known) => known.groupIdHex === id);
      return group ? work(group, accountIdHex) : refused({ code: "UnknownGroup", groupIdHex: id });
    });
  }

  const set = (group: FakeGroup, accountIdHex: string, change: Partial<FakeGroupLifecycle>) =>
    state.setGroupLifecycle(accountIdHex, group.groupIdHex, change);

  function byAdmin<Data>(
    scopeId: string,
    groupIdHex: string,
    work: (group: FakeGroup, accountIdHex: string) => OpenCommandResult<Data>,
  ) {
    return inGroup<Data>(scopeId, groupIdHex, true, (group, accountIdHex) => {
      const id = group.groupIdHex;
      if (!managementOf(group, accountIdHex).isSelfAdmin) return refused({ code: "NotGroupAdmin", groupIdHex: id });
      if (group.lifecycle.disbanding || group.lifecycle.disbanded) {
        return refused({ code: "GroupDisbanding", groupIdHex: id });
      }
      const { disbandingBlockers } = group.lifecycle;
      if (disbandingBlockers.length > 0) {
        return refused({ code: "DisbandingUnsupportedMembers", groupIdHex: id, memberIdsHex: disbandingBlockers });
      }
      const advisory = state.advisoryRefusal(accountIdHex, group);
      return advisory ? refused(advisory) : work(group, accountIdHex);
    });
  }

  /** Whether the group is in the state, which ends with it. */
  const acknowledged = (
    scopeId: string,
    groupIdHex: string,
    is: (lifecycle: FakeGroupLifecycle) => boolean,
    change: Partial<FakeGroupLifecycle>,
  ) =>
    inGroup<boolean>(scopeId, groupIdHex, true, (group, accountIdHex) => {
      if (!is(group.lifecycle)) return ok(false);
      set(group, accountIdHex, change);
      return ok(true);
    });

  const read = <Data>(scopeId: string, groupIdHex: string, of: (group: FakeGroup) => Data) =>
    inGroup<Data>(scopeId, groupIdHex, false, (group) => ok(of(group)));

  /** The account's group with this offer. */
  const offered = (accountIdHex: string, welcomeIdHex: string) =>
    state
      .of(accountIdHex)
      .find(({ lifecycle }) =>
        lifecycle.recovery.rejoinInvitations.some((offer) => offer.welcomeIdHex === welcomeIdHex.toLowerCase()),
      );

  return {
    leaveGroup: async (scopeId: string, groupIdHex: string) =>
      inGroup<SendSummary>(scopeId, groupIdHex, true, (group, accountIdHex) => {
        const { groupIdHex: id, lifecycle, memberIds } = group;
        const { isLastAdmin } = managementOf(group, accountIdHex);
        if (lifecycle.leaveRequestedAtMs !== null) return refused({ code: "LeaveAlreadyRequested", groupIdHex: id });
        if (!memberIds.includes(accountIdHex)) {
          return refused({ code: "MemberNotInGroup", groupIdHex: id, memberIdHex: accountIdHex });
        }
        if (lifecycle.disbanding || lifecycle.disbanded) return refused({ code: "GroupDisbanding", groupIdHex: id });
        if (isLastAdmin) return refused({ code: "WouldRemoveLastAdmin", groupIdHex: id });
        state.change(accountIdHex, id, {
          membership: "left",
          memberIds: memberIds.filter((member) => member !== accountIdHex),
          adminIds: group.adminIds.filter((admin) => admin !== accountIdHex),
        });
        return ok(published);
      }),

    cancelLeave: async (scopeId: string, groupIdHex: string) =>
      inGroup<null>(scopeId, groupIdHex, true, (group, accountIdHex) => {
        const { leaveBlocked, leaveRequestedAtMs } = group.lifecycle;
        if (!leaveBlocked || leaveRequestedAtMs === null) {
          return refused({ code: "LeaveNotBlocked", groupIdHex: group.groupIdHex });
        }
        set(group, accountIdHex, { leaveBlocked: false, leaveRequestedAtMs: null });
        state.change(accountIdHex, group.groupIdHex, { membership: "member" });
        return ok(null);
      }),

    forgetGroupLocal: async (scopeId: string, groupIdHex: string) => {
      const id = parsed(groupIdHex);
      if (typeof id !== "string") return refused(id);
      return inScope<boolean>(scopeId, true, (accountIdHex) => {
        const key = `${accountIdHex} ${id}`;
        if (forgotten.has(key)) return ok(false);
        if (!state.of(accountIdHex).some((group) => group.groupIdHex === id)) {
          return refused({ code: "UnknownGroup", groupIdHex: id });
        }
        forgotten.add(key);
        state.remove(accountIdHex, id);
        return ok(true);
      });
    },

    deleteGroupLocal: async (scopeId: string, groupIdHex: string) => {
      const id = parsed(groupIdHex);
      if (typeof id !== "string") return refused(id);
      return inScope<boolean>(scopeId, true, (accountIdHex) => {
        const known = state.of(accountIdHex).some((group) => group.groupIdHex === id);
        if (known) state.remove(accountIdHex, id);
        return ok(known);
      });
    },

    enableGroupDisbanding: async (scopeId: string, groupIdHex: string) =>
      byAdmin<GroupMutationResult>(scopeId, groupIdHex, (group, accountIdHex) => {
        set(group, accountIdHex, { disbandingEnabled: true });
        const after = state.change(accountIdHex, group.groupIdHex, { epoch: group.epoch + 1 });
        const local = accounts.list().accounts.map((account) => account.accountIdHex);
        return ok({ summary: published, ...snapshotOf(after, accountIdHex, local) });
      }),

    // It ends when a test says so, with `setGroupLifecycle`.
    disbandGroup: async (scopeId: string, groupIdHex: string) =>
      byAdmin<DisbandRequest>(scopeId, groupIdHex, (group, accountIdHex) => {
        if (!group.lifecycle.disbandingEnabled) {
          return refused({ code: "DisbandingNotEnabled", groupIdHex: group.groupIdHex });
        }
        const disbandRequest = { type: "pending" as const, requestedAtMs: Date.now() };
        set(group, accountIdHex, { disbanding: true, disbandRequest });
        return ok(disbandRequest);
      }),

    acknowledgeDisbandFailure: async (scopeId: string, groupIdHex: string) =>
      acknowledged(scopeId, groupIdHex, ({ disbandRequest }) => disbandRequest?.type === "failed", {
        disbandRequest: null,
      }),

    acknowledgeGroupCatchingUp: async (scopeId: string, groupIdHex: string) =>
      inGroup<boolean>(scopeId, groupIdHex, true, (group, accountIdHex) => {
        if (!group.lifecycle.catchingUp) return ok(false);
        state.admit(accountIdHex, group.groupIdHex, "catchingUp");
        return ok(true);
      }),

    acknowledgeGroupCommitUndelivered: async (scopeId: string, groupIdHex: string) =>
      inGroup<boolean>(scopeId, groupIdHex, true, (group, accountIdHex) => {
        const { delivery } = group.lifecycle;
        if (!delivery) return ok(false);
        state.admit(accountIdHex, group.groupIdHex, "commitUndelivered");
        const owed = delivery.owedRelayUrls.length > 0;
        set(group, accountIdHex, { delivery: owed ? { ...delivery, refusedRelays: [] } : null });
        return ok(true);
      }),

    groupCommitDelivery: async (scopeId: string, groupIdHex: string) =>
      read(scopeId, groupIdHex, ({ lifecycle }) => lifecycle.delivery),

    groupChangesNotDelivered: async (scopeId: string, groupIdHex: string) =>
      read(scopeId, groupIdHex, ({ lifecycle }) => lifecycle.notDelivered),

    groupPendingCommit: async (scopeId: string, groupIdHex: string) =>
      read(scopeId, groupIdHex, ({ lifecycle }) => lifecycle.pendingCommit),

    acknowledgeChangeNotDelivered: async (scopeId: string, groupIdHex: string, commitIdHex: string) =>
      inGroup<boolean>(scopeId, groupIdHex, true, (group, accountIdHex) => {
        const { notDelivered } = group.lifecycle;
        const kept = notDelivered.filter((change) => change.commitIdHex !== commitIdHex);
        if (kept.length === notDelivered.length) return ok(false);
        set(group, accountIdHex, { notDelivered: kept });
        return ok(true);
      }),

    groupRecoveryStatus: async (scopeId: string, groupIdHex: string) =>
      read(scopeId, groupIdHex, ({ groupIdHex: id, lifecycle }) => ({ groupIdHex: id, ...lifecycle.recovery })),

    confirmGroupRejoin: async (scopeId: string, welcomeIdHex: string, localStateToken: string) => {
      if (!isHex(welcomeIdHex)) return invalidHex("invalid Welcome identifier");
      if (localStateToken.length !== 64) return invalidHex("rejoin token must contain 32 bytes");
      if (!isHex(localStateToken)) return invalidHex("invalid rejoin token");
      return inScope(scopeId, true, (accountIdHex) => {
        const group = offered(accountIdHex, welcomeIdHex);
        const { recovery } = group?.lifecycle ?? {};
        const offer = recovery?.rejoinInvitations.find((one) => one.welcomeIdHex === welcomeIdHex.toLowerCase());
        if (!group || !recovery || offer?.localStateToken !== localStateToken) {
          return refused({ code: "Runtime", details: "the rejoin offer is not current" });
        }
        const after = { ...recovery, automaticRecoveryFailed: false, rejoinInvitations: [] };
        set(group, accountIdHex, { recovery: after });
        return ok({ groupIdHex: group.groupIdHex, ...after });
      });
    },

    declineGroupRejoin: async (scopeId: string, welcomeIdHex: string) => {
      if (!isHex(welcomeIdHex)) return invalidHex("invalid Welcome identifier");
      return inScope<null>(scopeId, true, (accountIdHex) => {
        const group = offered(accountIdHex, welcomeIdHex);
        if (!group) return refused({ code: "Runtime", details: "there is no such rejoin offer" });
        const { recovery } = group.lifecycle;
        const rejoinInvitations = recovery.rejoinInvitations.filter(
          (offer) => offer.welcomeIdHex !== welcomeIdHex.toLowerCase(),
        );
        set(group, accountIdHex, { recovery: { ...recovery, rejoinInvitations } });
        return ok(null);
      });
    },

    quarantinedGroups: async (scopeId: string) =>
      inScope(scopeId, false, (accountIdHex) =>
        ok(state.quarantined(accountIdHex).map(({ groupIdHex, reason }) => ({ groupIdHex, reason }))),
      ),

    retryHydrateQuarantinedGroup: async (scopeId: string, groupIdHex: string) => {
      const id = parsed(groupIdHex);
      if (typeof id !== "string") return refused(id);
      return inScope<boolean>(scopeId, true, (accountIdHex) => {
        const all = state.quarantined(accountIdHex);
        const group = all.find((known) => known.groupIdHex === id);
        if (!group) return refused({ code: "UnknownGroup", groupIdHex: id });
        if (group.recovers !== true) return ok(false);
        state.setQuarantinedGroups(
          accountIdHex,
          all.filter((known) => known !== group),
        );
        return ok(true);
      });
    },
  };
}) satisfies FakeArea;
