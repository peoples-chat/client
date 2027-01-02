// SPDX-License-Identifier: AGPL-3.0-only
// The refusals are those of core/crates/domain/src/chats/groups/rules.rs.
import type {
  CommandError,
  CreateGroupOptions,
  GroupCreationResult,
  GroupInviteResult,
  GroupMutationResult,
  GroupRecord,
  GroupRoster,
  InviteMembersResult,
  MemberResolutionOutcome,
  OpenCommandResult,
  OpenError,
  PendingWelcomeDelivery,
  SendSummary,
} from "../../backend";
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import { type FakeGroup, managementOf, membersOf, recordOf, snapshotOf } from "../groups";
import { findPerson } from "./people";

const refused = (error: OpenError): { status: "error"; error: OpenError } => ({ status: "error", error });
const invalidIdentity = fail({ code: "InvalidIdentity", details: "invalid Nostr public key" });

export const published: SendSummary = {
  published: 1,
  messageIds: ["0".repeat(64)],
  acceptDisposition: "published",
  maintenanceDisposition: "ready",
};

export const groups = (({ accounts, runtime, subscriptions, groups: state, kept }: FakeContext) => {
  /** Runs `work` for the scope's account. `userAction`: it brings a suspended runtime back in Rust, so it works then. */
  function inScope<Data>(
    scopeId: string,
    userAction: boolean,
    work: (accountIdHex: string) => OpenCommandResult<Data>,
  ): OpenCommandResult<Data> {
    const { phase } = runtime.state();
    if (phase !== "running" && !(userAction && phase === "suspended")) return refused({ code: "runtimeUnavailable" });
    const accountIdHex = subscriptions.accountOf(scopeId);
    return accountIdHex === undefined ? refused({ code: "scopeClosed" }) : work(accountIdHex);
  }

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

  const localIds = () => accounts.list().accounts.map(({ accountIdHex }) => accountIdHex);

  /** Each once, in the order asked for; undefined when one is nobody. */
  function outcomesOf(memberRefs: string[]): MemberResolutionOutcome[] | undefined {
    const ids = memberRefs.map((ref) => findPerson(ref)?.accountIdHex);
    if (ids.some((id) => id === undefined)) return undefined;
    return [...new Set(ids)].map((id) => {
      const status = state.statusOf(id ?? "");
      return { accountIdHex: id ?? "", status, selectedDeviceCount: status === "selected" ? 1 : 0 };
    });
  }

  const selected = (outcomes: MemberResolutionOutcome[]) =>
    outcomes.filter(({ status }) => status === "selected").map(({ accountIdHex }) => accountIdHex);

  function mutate(accountIdHex: string, group: FakeGroup, change: Partial<FakeGroup>): GroupMutationResult {
    const after = state.change(accountIdHex, group.groupIdHex, { ...change, epoch: group.epoch + 1 });
    return { summary: published, ...snapshotOf(after, accountIdHex, localIds()) };
  }

  /** A change of the group by an admin, which MDK refuses while the group may be behind or its last change undelivered. */
  function byAdmin<Data>(
    scopeId: string,
    groupIdHex: string,
    work: (group: FakeGroup, accountIdHex: string) => OpenCommandResult<Data>,
  ): OpenCommandResult<Data> {
    return inGroup(scopeId, groupIdHex, true, (group, accountIdHex) => {
      if (!managementOf(group, accountIdHex).isSelfAdmin) {
        return refused({ code: "NotGroupAdmin", groupIdHex: group.groupIdHex });
      }
      const advisory = state.advisoryRefusal(accountIdHex, group);
      return advisory ? refused(advisory) : work(group, accountIdHex);
    });
  }

  const changed = (scopeId: string, groupIdHex: string, change: Partial<FakeGroup>) =>
    byAdmin<SendSummary>(scopeId, groupIdHex, (group, accountIdHex) => ok(mutate(accountIdHex, group, change).summary));

  /** A change of one of the group's members by an admin. */
  function ofMember(
    scopeId: string,
    groupIdHex: string,
    memberRef: string,
    work: (group: FakeGroup, accountIdHex: string, id: string) => OpenCommandResult<GroupMutationResult>,
  ) {
    return byAdmin<GroupMutationResult>(scopeId, groupIdHex, (group, accountIdHex) => {
      const member = memberOf(group, memberRef);
      return typeof member === "string" ? work(group, accountIdHex, member) : refused(member);
    });
  }

  return {
    prewarmGroupMemberKeyPackages: async (scopeId: string, memberRefs: string[]) => {
      const outcomes = outcomesOf(memberRefs);
      if (!outcomes) return invalidIdentity;
      return inScope(scopeId, false, () =>
        ok({
          requestedMembers: memberRefs.length,
          uniqueMembers: outcomes.length,
          reusedMembers: 0,
          networkResolvedMembers: selected(outcomes).length,
        }),
      );
    },

    existingDirectConversation: async (scopeId: string, memberRef: string) => {
      const person = findPerson(memberRef);
      if (!person) return invalidIdentity;
      return inScope(scopeId, false, (accountIdHex) => {
        const group = directChat(state.of(accountIdHex), person.accountIdHex, accountIdHex);
        if (!group) return ok(null);
        return ok({
          groupIdHex: group.groupIdHex,
          reusable: true,
          lifecycleState: "stable" as const,
          selfMembership: group.membership,
          pendingConfirmation: group.invited,
          leaveRequestPending: false,
          disbanding: false,
          archived: group.archived,
          activitySortAt: 0,
        });
      });
    },

    startDirectConversation: async (scopeId: string, memberRef: string, asked: number | null) => {
      // Without a time, the device's default timer for new chats.
      const disappearingMessageSecs = asked ?? kept.settings.defaultTimerSeconds;
      const person = findPerson(memberRef);
      if (!person) return invalidIdentity;
      return inScope<string>(scopeId, true, (accountIdHex) => {
        const peer = person.accountIdHex;
        const known = directChat(state.of(accountIdHex), peer, accountIdHex);
        if (known) return ok(known.groupIdHex);
        const failure = unreachable(peer)[state.statusOf(peer)];
        if (failure) return refused(failure);
        const both = [accountIdHex, peer];
        const chat = state.create(accountIdHex, { name: "", memberIds: both, adminIds: both, disappearingMessageSecs });
        return ok(chat.row.groupIdHex);
      });
    },

    createGroup: async (
      scopeId: string,
      name: string,
      memberRefs: string[],
      options: Partial<CreateGroupOptions>,
    ): Promise<OpenCommandResult<GroupCreationResult>> => {
      if (options.initialImage && !isBase64(options.initialImage.data)) return notBase64;
      const memberOutcomes = outcomesOf(memberRefs);
      if (!memberOutcomes) return invalidIdentity;
      return inScope<GroupCreationResult>(scopeId, true, (accountIdHex) => {
        const members = selected(memberOutcomes);
        if (memberOutcomes.length > 0 && members.length === 0) return ok({ created: null, memberOutcomes });
        const { row } = state.create(accountIdHex, {
          name,
          memberIds: [accountIdHex, ...members],
          description: options.description ?? "",
          disappearingMessageSecs: options.disappearingMessageSecs ?? 0,
          imageHashHex: options.initialImage ? "1".repeat(64) : null,
        });
        return ok({ created: { groupIdHex: row.groupIdHex, chatListRow: row }, memberOutcomes });
      });
    },

    groupConversationSnapshot: async (scopeId: string, groupIdHex: string) =>
      inGroup(scopeId, groupIdHex, false, (group, accountIdHex) => ok(snapshotOf(group, accountIdHex, localIds()))),

    groupRoster: async (scopeId: string, groupIdHex: string) =>
      inGroup<GroupRoster>(scopeId, groupIdHex, false, (group, accountIdHex) =>
        ok({
          groupIdHex: group.groupIdHex,
          members: membersOf(group, accountIdHex, localIds()),
          epoch: String(group.epoch),
          rosterRevision: String(group.epoch * 4),
          selfMembership: group.membership,
          memberCount: group.memberIds.length,
          lifecycleState: "stable",
        }),
      ),

    groupMemberIdsPage: async (scopeId: string, groupIdsHex: string[]) => {
      if (groupIdsHex.length > 100) return refused({ code: "InvalidGroupMembershipPage", maxGroups: 100 });
      const ids = groupIdsHex.map(parsed);
      const bad = ids.find((id) => typeof id !== "string");
      if (bad) return refused(bad as CommandError);
      return inScope(scopeId, false, (accountIdHex) => {
        const known = new Map(state.of(accountIdHex).map((group) => [group.groupIdHex, group]));
        const unknown = ids.find((id) => !known.has(id as string));
        if (unknown !== undefined) return refused({ code: "UnknownGroup", groupIdHex: unknown as string });
        return ok(
          ids.flatMap((id) => {
            const group = known.get(id as string);
            if (!group) return [];
            return [{ groupIdHex: group.groupIdHex, memberIdsHex: group.memberIds, adminIdsHex: group.adminIds }];
          }),
        );
      });
    },

    inviteMembers: async (
      scopeId: string,
      groupIdHex: string,
      memberRefs: string[],
      initialAdminRefs: string[],
    ): Promise<OpenCommandResult<GroupInviteResult>> =>
      byAdmin(scopeId, groupIdHex, (group, accountIdHex) => {
        const memberOutcomes = outcomesOf(memberRefs);
        const initialAdmins = outcomesOf(initialAdminRefs)?.map((admin) => admin.accountIdHex);
        if (!memberOutcomes || !initialAdmins) return invalidIdentity;
        const members = selected(memberOutcomes);
        const answer = (invite: InviteMembersResult, after: FakeGroup) =>
          ok({ invite, ...snapshotOf(after, accountIdHex, localIds()) });
        if (members.length === 0) return answer({ summary: null, memberOutcomes }, group);
        // As MDK: who is in the group already has no device to add.
        if (members.every((id) => group.memberIds.includes(id))) {
          return refused({ code: "Runtime", details: "other: the invite adds no device: each one is already in the group" });
        }
        const after = state.change(accountIdHex, group.groupIdHex, {
          memberIds: [...new Set([...group.memberIds, ...members])],
          adminIds: [...new Set([...group.adminIds, ...initialAdmins.filter((id) => members.includes(id))])],
          epoch: group.epoch + 1,
        });
        return answer({ summary: published, memberOutcomes }, after);
      }),

    removeMembers: async (scopeId: string, groupIdHex: string, memberRefs: string[]) =>
      byAdmin<GroupMutationResult>(scopeId, groupIdHex, (group, accountIdHex) => {
        const removed: string[] = [];
        for (const memberRef of memberRefs) {
          const member = memberOf(group, memberRef);
          if (typeof member !== "string") return refused(member);
          if (member === accountIdHex) return refused({ code: "AdminCannotSelfRemove", groupIdHex: group.groupIdHex });
          removed.push(member);
        }
        const stays = (id: string) => !removed.includes(id);
        const change = { memberIds: group.memberIds.filter(stays), adminIds: group.adminIds.filter(stays) };
        return ok(mutate(accountIdHex, group, change));
      }),

    promoteAdmin: async (scopeId: string, groupIdHex: string, memberRef: string) =>
      ofMember(scopeId, groupIdHex, memberRef, (group, accountIdHex, id) =>
        group.adminIds.includes(id)
          ? refused({ code: "AlreadyAdmin", groupIdHex: group.groupIdHex, memberIdHex: id })
          : ok(mutate(accountIdHex, group, { adminIds: [...group.adminIds, id] })),
      ),

    demoteAdmin: async (scopeId: string, groupIdHex: string, memberRef: string) =>
      ofMember(scopeId, groupIdHex, memberRef, (group, accountIdHex, id) => {
        if (!group.adminIds.includes(id)) {
          return refused({ code: "NotAdmin", groupIdHex: group.groupIdHex, memberIdHex: id });
        }
        if (group.adminIds.length === 1) return refused({ code: "WouldRemoveLastAdmin", groupIdHex: group.groupIdHex });
        return ok(mutate(accountIdHex, group, { adminIds: group.adminIds.filter((admin) => admin !== id) }));
      }),

    selfDemoteAdmin: async (scopeId: string, groupIdHex: string) =>
      inGroup<GroupMutationResult>(scopeId, groupIdHex, true, (group, accountIdHex) => {
        const { isSelfAdmin, isLastAdmin } = managementOf(group, accountIdHex);
        if (!isSelfAdmin) return refused({ code: "NotAdmin", groupIdHex: group.groupIdHex, memberIdHex: accountIdHex });
        if (isLastAdmin) return refused({ code: "WouldRemoveLastAdmin", groupIdHex: group.groupIdHex });
        // Stepping down is a change of the group too, also before a leave or a decline.
        const advisory = state.advisoryRefusal(accountIdHex, group);
        if (advisory) return refused(advisory);
        return ok(mutate(accountIdHex, group, { adminIds: group.adminIds.filter((id) => id !== accountIdHex) }));
      }),

    updateGroupProfile: async (scopeId: string, groupIdHex: string, name: string | null, description: string | null) =>
      changed(scopeId, groupIdHex, {
        ...(name === null ? {} : { name }),
        ...(description === null ? {} : { description }),
      }),

    updateGroupImage: async (
      scopeId: string,
      groupIdHex: string,
      data: string,
      _mediaType: string,
    ): Promise<OpenCommandResult<SendSummary>> => {
      if (!isBase64(data)) return notBase64;
      if (data === "") {
        const details = "group image cannot be empty; use clear_group_image to remove it";
        return refused({ code: "InvalidMediaReference", details });
      }
      return changed(scopeId, groupIdHex, { imageHashHex: "1".repeat(64) });
    },

    clearGroupImage: async (scopeId: string, groupIdHex: string) => changed(scopeId, groupIdHex, { imageHashHex: null }),

    updateGroupAvatarUrl: async (
      scopeId: string,
      groupIdHex: string,
      url: string | null,
      _dim: string | null,
      _thumbhash: string | null,
    ): Promise<OpenCommandResult<SendSummary>> => {
      if (url !== null && !url.startsWith("https://")) {
        return refused({ code: "Runtime", details: "the address of a picture has to be HTTPS" });
      }
      return changed(scopeId, groupIdHex, { avatarUrl: url });
    },

    acceptGroupInvite: async (scopeId: string, groupIdHex: string) =>
      inGroup<GroupRecord>(scopeId, groupIdHex, true, (group, accountIdHex) =>
        group.invited
          ? ok(recordOf(state.change(accountIdHex, group.groupIdHex, { invited: false })))
          : refused({ code: "GroupInviteNotPending" }),
      ),

    // As MDK, it leaves a group that was accepted too.
    declineGroupInvite: async (scopeId: string, groupIdHex: string) =>
      inGroup(scopeId, groupIdHex, true, (group, accountIdHex) => {
        const { groupIdHex: id, membership } = group;
        if (membership !== "member") return refused({ code: "LeaveAlreadyRequested", groupIdHex: id });
        if (managementOf(group, accountIdHex).requiresSelfDemoteBeforeLeave) {
          return refused({ code: "AdminCannotSelfRemove", groupIdHex: id });
        }
        const answered = state.change(accountIdHex, id, { invited: false, archived: true });
        state.change(accountIdHex, id, { membership: "left", memberIds: group.memberIds.filter((member) => member !== accountIdHex) });
        return ok({ group: recordOf(answered), summary: published });
      }),

    // The fake's invitations always arrive.
    pendingWelcomeDeliveries: async (scopeId: string) =>
      inScope<PendingWelcomeDelivery[]>(scopeId, false, () => ok([])),
  };
}) satisfies FakeArea;

const notBase64 = fail({ code: "InvalidMediaReference", details: "the picture is not base64" });
const isBase64 = (data: string) => /^[A-Za-z0-9+/]*={0,2}$/.test(data) && data.length % 4 === 0;

/** Why a direct chat cannot be started with somebody. */
const unreachable = (account: string): Record<MemberResolutionOutcome["status"], CommandError | undefined> => ({
  selected: undefined,
  missingKeyPackage: { code: "MissingKeyPackage", account, reason: "notFound" },
  obsoleteKeyPackage: { code: "MissingKeyPackage", account, reason: "obsoleteOnly" },
  invalidKeyPackage: { code: "InvalidKeyPackageEvent", details: "invalid key package" },
  incompatibleKeyPackage: { code: "InvalidKeyPackageEvent", details: "incompatible key package" },
  missingInboxRoute: { code: "MissingMemberInboxRoute", account },
  incomplete: { code: "DirectoryLookupIncomplete", account },
});

function directChat(groups: FakeGroup[], peer: string, accountIdHex: string): FakeGroup | undefined {
  return groups.find(
    ({ name, membership, memberIds }) =>
      name === "" &&
      membership === "member" &&
      memberIds.length === 2 &&
      memberIds.includes(peer) &&
      memberIds.includes(accountIdHex),
  );
}

function memberOf(group: FakeGroup, memberRef: string): string | CommandError {
  const id = findPerson(memberRef)?.accountIdHex;
  if (id === undefined) return invalidIdentity.error;
  return group.memberIds.includes(id)
    ? id
    : { code: "MemberNotInGroup", groupIdHex: group.groupIdHex, memberIdHex: id };
}

/** As `group_id_from_hex` in core/crates/marmot/src/ids.rs. */
export function parsed(groupIdHex: string): string | CommandError {
  const id = groupIdHex.trim().toLowerCase();
  if (id === "") return { code: "InvalidHex", details: "group id must not be empty" };
  if (id.length > 2048) return { code: "InvalidHex", details: "group id exceeds 1024 bytes" };
  return /^([0-9a-f]{2})+$/.test(id) ? id : { code: "InvalidHex", details: "invalid hex" };
}
