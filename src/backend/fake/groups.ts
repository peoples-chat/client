// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise (shape): whitenoise-mac/whitenoise-mac/DebugSupport/FakeMarmotRuntime.swift. What can be
// offered is as in MDK v0.19.0: crates/marmot-app/src/conversation_presentation, as far as the fake needs it.
// The groups of the fake's accounts. Every account has its own: nobody else sees a change.
import type {
  ChatListRow,
  CommandError,
  DisbandRequest,
  GroupChangeNotDelivered,
  GroupCommitDelivery,
  GroupConversationSnapshot,
  GroupManagementState,
  GroupMemberDetails,
  GroupPendingCommit,
  GroupRecord,
  GroupRecoveryStatus,
  MemberResolutionStatus,
  QuarantinedGroup,
} from "../backend";
import { type FakeChat, newChat } from "./chats";
import { fakePeople } from "./fixtures";
import { chatMembers, seedProfiles } from "./people";

/** A group as it is now. A change replaces it. */
export interface FakeGroup {
  groupIdHex: string;
  name: string;
  description: string;
  memberIds: string[];
  adminIds: string[];
  invited: boolean;
  archived: boolean;
  membership: GroupRecord["selfMembership"];
  welcomer: string | null;
  disappearingMessageSecs: number;
  avatarUrl: string | null;
  imageHashHex: string | null;
  epoch: number;
  lifecycle: FakeGroupLifecycle;
}

/** Where a group stands between being left, ended and recovered. */
export interface FakeGroupLifecycle {
  /** The account asked to leave, and that is not over. */
  leaveRequestedAtMs: number | null;
  leaveBlocked: boolean;
  disbandingEnabled: boolean;
  disbandingBlockers: string[];
  disbanding: boolean;
  disbandRequest: DisbandRequest | null;
  disbanded: boolean;
  catchingUp: boolean;
  convergenceParked: boolean;
  delivery: GroupCommitDelivery | null;
  pendingCommit: GroupPendingCommit | null;
  notDelivered: GroupChangeNotDelivered[];
  recovery: Omit<GroupRecoveryStatus, "groupIdHex">;
}

const healthy: FakeGroupLifecycle = {
  leaveRequestedAtMs: null,
  leaveBlocked: false,
  disbandingEnabled: false,
  disbandingBlockers: [],
  disbanding: false,
  disbandRequest: null,
  disbanded: false,
  catchingUp: false,
  convergenceParked: false,
  delivery: null,
  pendingCommit: null,
  notDelivered: [],
  recovery: {
    automaticRecoveryFailed: false,
    pendingReinvites: 0,
    failedReinvites: 0,
    rejoinInvitations: [],
    historyMayBeIncomplete: false,
    historyNoticeIds: [],
  },
};

/** What the chat list and the conversation show of a change. */
export interface FakeGroupChange {
  groupIdHex: string;
  row: Partial<ChatListRow>;
  /** A new title. */
  title?: string | undefined;
  /** A new picture, or null when it was removed. */
  avatarAsset?: FakeChat["avatarAsset"];
  /** The chat, when it is new. */
  created?: FakeChat;
  /** The chat is gone from this device. */
  removed?: true;
}

/** What tests do with groups. */
export interface FakeGroups {
  /** What becomes of somebody who is to be added. At first all can be but the last of `fakePeople`. */
  setMemberStatus(accountIdHex: string, status: MemberResolutionStatus): void;
  /** Who the admins of an account's group are, such as of one it was invited to. */
  setGroupAdmins(accountIdHex: string, groupIdHex: string, adminIds: string[]): void;
  /** Changes where a group of an account stands, and tells the front end. */
  setGroupLifecycle(accountIdHex: string, groupIdHex: string, change: Partial<FakeGroupLifecycle>): void;
  /** The groups of an account that could not be opened, and whether a retry opens one. */
  setQuarantinedGroups(accountIdHex: string, groups: (QuarantinedGroup & { recovers?: boolean })[]): void;
  /**
   * Another member's leave reaches an account's group as a commit, as MDK makes one by itself for somebody who declined
   * the invitation: they are no longer a member, the epoch moves, and the front end is told the group's new state.
   */
  commitLeave(accountIdHex: string, groupIdHex: string, memberIdHex: string): void;
  /**
   * An account's chat becomes an invitation from `welcomerIdHex` that waits for an answer, as when a Welcome was just
   * admitted. For a chat of two, which MDK makes with both people as admins.
   */
  setInvited(accountIdHex: string, groupIdHex: string, welcomerIdHex: string): void;
}

export interface FakeGroupState extends FakeGroups {
  quarantined(accountIdHex: string): (QuarantinedGroup & { recovers?: boolean })[];
  remove(accountIdHex: string, groupIdHex: string): void;
  of(accountIdHex: string): FakeGroup[];
  statusOf(accountIdHex: string): MemberResolutionStatus;
  create(accountIdHex: string, group: Pick<FakeGroup, "name" | "memberIds"> & Partial<FakeGroup>): FakeChat;
  change(accountIdHex: string, groupIdHex: string, change: Partial<FakeGroup>): FakeGroup;
  /** Runs `handler` when a group changed or is new. */
  onChange(handler: (accountIdHex: string, change: FakeGroupChange) => void): void;
  /**
   * MDK's advisory refusal of a change of the group, if it has one. An attempt that passes uses up what was admitted, also
   * one that fails later.
   */
  advisoryRefusal(accountIdHex: string, group: FakeGroup): CommandError | undefined;
  /** After the user's consent: admits one attempt past the refusal. */
  admit(accountIdHex: string, groupIdHex: string, advisory: FakeAdvisory): void;
}

export type FakeAdvisory = "catchingUp" | "commitUndelivered";

/** Only after two minutes are group changes refused for what is owed. */
const owedRefusedAfterSeconds = 120;

function advisoriesOf({ catchingUp, delivery }: FakeGroupLifecycle): FakeAdvisory[] {
  const owedTooLong =
    delivery !== null &&
    delivery.owedRelayUrls.length > 0 &&
    Date.now() / 1000 - delivery.since >= owedRefusedAfterSeconds;
  const undelivered = owedTooLong || (delivery?.refusedRelays.length ?? 0) > 0;
  return [...(catchingUp ? ["catchingUp" as const] : []), ...(undelivered ? ["commitUndelivered" as const] : [])];
}

export function createFakeGroups(
  emitUpdated: (updated: { accountIdHex: string; groupIdHex: string }) => void = () => {},
  /** Which of the seeded groups an account has: all, at first. A new install (`?new`) has none, as it has no chats. */
  seeds: (accountIdHex: string) => FakeGroup[] = seedGroups,
): FakeGroupState {
  const quarantined = new Map<string, (QuarantinedGroup & { recovers?: boolean })[]>();
  const accounts = new Map<string, FakeGroup[]>();
  const statuses = new Map<string, MemberResolutionStatus>([[fakePeople.at(-1)?.accountIdHex ?? "", "missingKeyPackage"]]);
  const handlers: ((accountIdHex: string, change: FakeGroupChange) => void)[] = [];
  /** By account and group: what the user consented to for the next attempt. */
  const admitted = new Map<string, Set<FakeAdvisory>>();
  let created = 0;

  function of(accountIdHex: string) {
    const known = accounts.get(accountIdHex) ?? seeds(accountIdHex);
    accounts.set(accountIdHex, known);
    return known;
  }

  const tell = (accountIdHex: string, change: FakeGroupChange) => {
    for (const handler of handlers) handler(accountIdHex, change);
  };

  const state: FakeGroupState = {
    of,
    setGroupAdmins(accountIdHex, groupIdHex, adminIds) {
      const groups = of(accountIdHex);
      accounts.set(accountIdHex, groups.map((group) => (group.groupIdHex === groupIdHex ? { ...group, adminIds } : group)));
    },
    setGroupLifecycle(accountIdHex, groupIdHex, change) {
      const group = of(accountIdHex).find((known) => known.groupIdHex === groupIdHex);
      if (!group) throw new Error("the account has no such group");
      state.change(accountIdHex, groupIdHex, { lifecycle: { ...group.lifecycle, ...change } });
      emitUpdated({ accountIdHex, groupIdHex });
    },
    setQuarantinedGroups: (accountIdHex, groups) => void quarantined.set(accountIdHex, groups),
    commitLeave(accountIdHex, groupIdHex, memberIdHex) {
      const group = of(accountIdHex).find((known) => known.groupIdHex === groupIdHex);
      if (!group) throw new Error("the account has no such group");
      const others = (ids: string[]) => ids.filter((id) => id !== memberIdHex);
      state.change(accountIdHex, groupIdHex, {
        memberIds: others(group.memberIds),
        adminIds: others(group.adminIds),
        epoch: group.epoch + 1,
      });
      emitUpdated({ accountIdHex, groupIdHex });
    },
    setInvited(accountIdHex, groupIdHex, welcomerIdHex) {
      state.change(accountIdHex, groupIdHex, { invited: true, welcomer: welcomerIdHex });
      emitUpdated({ accountIdHex, groupIdHex });
    },
    quarantined: (accountIdHex) => quarantined.get(accountIdHex) ?? [],
    remove(accountIdHex, groupIdHex) {
      accounts.set(
        accountIdHex,
        of(accountIdHex).filter((group) => group.groupIdHex !== groupIdHex),
      );
      tell(accountIdHex, { groupIdHex, row: {}, removed: true });
    },
    setMemberStatus: (accountIdHex, status) => void statuses.set(accountIdHex, status),
    statusOf: (accountIdHex) => statuses.get(accountIdHex) ?? "selected",
    onChange: (handler) => void handlers.push(handler),
    advisoryRefusal(accountIdHex, { groupIdHex, lifecycle }) {
      const key = `${accountIdHex} ${groupIdHex}`;
      const consented = admitted.get(key);
      const refusal = advisoriesOf(lifecycle).find((advisory) => !consented?.has(advisory));
      if (refusal === "catchingUp") return { code: "GroupCatchingUp", groupIdHex };
      if (refusal === "commitUndelivered") return { code: "GroupCommitUndelivered", groupIdHex };
      admitted.delete(key);
      return undefined;
    },
    admit(accountIdHex, groupIdHex, advisory) {
      const key = `${accountIdHex} ${groupIdHex}`;
      admitted.set(key, new Set([...(admitted.get(key) ?? []), advisory]));
    },
    create(accountIdHex, group) {
      created += 1;
      const peerId = group.name === "" && group.memberIds.length === 2 ? (group.memberIds[1] ?? null) : null;
      const chat = newChat(accountIdHex, created, titleOf(accountIdHex, group), group.name, peerId);
      const { groupIdHex } = chat.row;
      accounts.set(accountIdHex, [...of(accountIdHex), { ...plain(groupIdHex, accountIdHex), ...group, groupIdHex }]);
      tell(accountIdHex, { groupIdHex, row: {}, created: chat });
      return chat;
    },
    change(accountIdHex, groupIdHex, change) {
      const known = of(accountIdHex);
      const index = known.findIndex((group) => group.groupIdHex === groupIdHex);
      const before = known[index];
      if (!before) throw new Error("the account has no such group");
      const after = { ...before, ...change };
      known[index] = after;
      const row = {
        groupName: after.name,
        avatarUrl: after.avatarUrl,
        pendingConfirmation: after.invited,
        selfMembership: after.membership,
        leaveRequestPending: after.lifecycle.leaveRequestedAtMs !== null,
        leaveRequestedAtMs: after.lifecycle.leaveRequestedAtMs,
        leaveBlocked: after.lifecycle.leaveBlocked,
        lifecycleState: lifecycleStateOf(after),
        disbanding: after.lifecycle.disbanding,
        disbandRequest: after.lifecycle.disbandRequest,
        // The chat list's own archiving stays.
        ...(after.archived && !before.archived ? { archived: true } : {}),
      };
      const title = after.name === before.name ? undefined : titleOf(accountIdHex, after);
      const picture =
        after.imageHashHex === before.imageHashHex
          ? {}
          : { avatarAsset: after.imageHashHex === null ? null : groupPicture(groupIdHex, after.imageHashHex) };
      tell(accountIdHex, { groupIdHex, row: title === undefined ? row : { ...row, title }, title, ...picture });
      return after;
    },
  };
  return state;
}

const lifecycleStateOf = (group: FakeGroup): GroupManagementState["lifecycleState"] => (group.lifecycle.disbanded ? "disbanded" : "stable");

const plain = (groupIdHex: string, accountIdHex: string): FakeGroup => ({
  groupIdHex,
  name: "",
  description: "",
  memberIds: [accountIdHex],
  adminIds: [accountIdHex],
  invited: false,
  archived: false,
  membership: "member",
  welcomer: null,
  disappearingMessageSecs: 0,
  avatarUrl: null,
  imageHashHex: null,
  epoch: 1,
  lifecycle: healthy,
});

const names = seedProfiles();
const nameOf = (id: string) => names.get(id)?.displayName ?? null;

function titleOf(accountIdHex: string, { name, memberIds }: Pick<FakeGroup, "name" | "memberIds">): string {
  if (name !== "") return name;
  const others = memberIds.filter((id) => id !== accountIdHex).map((id) => nameOf(id) ?? "Somebody");
  return others.length > 0 ? others.join(", ") : "Unnamed group";
}

/** The account is an admin of all its groups but the one it was invited to and "Book club"; of "Weekend trip", the only one. */
export function seedGroups(accountIdHex: string): FakeGroup[] {
  return chatMembers(accountIdHex).map((chat) => {
    const [other] = chat.memberIds.filter((id) => id !== accountIdHex);
    const admins = [accountIdHex, other ?? accountIdHex];
    const theirs = chat.invited || chat.name === "Book club";
    return {
      ...plain(chat.groupIdHex, accountIdHex),
      name: chat.name ?? "",
      description: chat.name === "Book club" ? "One book a month" : "",
      memberIds: chat.memberIds,
      adminIds: theirs ? admins.slice(1) : chat.name === "Weekend trip" ? admins.slice(0, 1) : admins,
      invited: chat.invited,
      archived: chat.archived,
      membership: chat.member ? "member" : "left",
      welcomer: theirs ? (other ?? null) : null,
    };
  });
}

export function recordOf(group: FakeGroup): GroupRecord {
  return {
    groupIdHex: group.groupIdHex,
    protocolProfile: "current",
    endpoint: "wss://relay.example",
    profilePresent: true,
    name: group.name,
    description: group.description,
    admins: group.adminIds,
    relays: ["wss://relay.example"],
    nostrGroupIdHex: group.groupIdHex.repeat(2),
    avatarUrl: group.avatarUrl,
    avatarDim: null,
    avatarThumbhash: null,
    imageHashHex: group.imageHashHex,
    encryptedMedia: {
      componentId: 0,
      component: "marmot.group.encrypted-media.v2",
      required: true,
      version: "v2",
      mediaFormat: "encrypted-media-v2",
      allowedLocatorKinds: ["blossom-v1"],
      defaultBlobEndpoints: [{ locatorKind: "blossom-v1", baseUrl: "https://media.example" }],
      takesMedia: true,
    },
    disappearingMessageSecs: group.disappearingMessageSecs,
    archived: group.archived,
    pendingConfirmation: group.invited,
    unrecoverable: false,
    selfMembership: group.membership,
    leaveRequestPending: group.lifecycle.leaveRequestedAtMs !== null,
    leaveRequestedAtMs: group.lifecycle.leaveRequestedAtMs,
    leaveBlocked: group.lifecycle.leaveBlocked,
    disbanding: group.lifecycle.disbanding,
    disbandRequest: group.lifecycle.disbandRequest,
    disbanded: group.lifecycle.disbanded,
    welcomerAccountIdHex: group.welcomer,
    viaWelcomeMessageIdHex: null,
  };
}

/** `localIds`: the accounts of this device. */
export function membersOf(group: FakeGroup, accountIdHex: string, localIds: string[]): GroupMemberDetails[] {
  return group.memberIds.map((id) => ({
    memberIdHex: id,
    account: localIds.includes(id) ? id : null,
    local: localIds.includes(id),
    isAdmin: group.adminIds.includes(id),
    isSelf: id === accountIdHex,
    npub: fakePeople.find((person) => person.accountIdHex === id)?.npub ?? "",
    displayName: nameOf(id),
    deviceCount: 1,
  }));
}

export function managementOf(group: FakeGroup, accountIdHex: string): GroupManagementState {
  const isMember = group.memberIds.includes(accountIdHex) && group.membership === "member";
  const { lifecycle } = group;
  const leaving = lifecycle.leaveRequestedAtMs !== null;
  // MDK's `ordinary` (conversation_presentation/capabilities.rs): active, so not invited or leaving, and not ending.
  const usable = isMember && !group.invited && !leaving && !lifecycle.disbanding && !lifecycle.disbanded;
  const isSelfAdmin = isMember && group.adminIds.includes(accountIdHex);
  const isLastAdmin = isSelfAdmin && group.adminIds.length === 1;
  return {
    myAccountIdHex: accountIdHex,
    isSelfAdmin,
    isLastAdmin,
    canInvite: usable && isSelfAdmin,
    canLeave: usable && !leaving && !isLastAdmin,
    // Leaving is another area's, which steps down by itself.
    requiresSelfDemoteBeforeLeave: group.invited && isSelfAdmin,
    leaveRequestPending: leaving,
    leaveRequestedAtMs: lifecycle.leaveRequestedAtMs,
    leaveBlocked: lifecycle.leaveBlocked,
    canCancelLeave: leaving && lifecycle.leaveBlocked,
    lifecycleState: lifecycleStateOf(group),
    disbandingEnabled: lifecycle.disbandingEnabled,
    disbanding: lifecycle.disbanding,
    canEnableDisbanding:
      usable && isSelfAdmin && !lifecycle.disbandingEnabled && lifecycle.disbandingBlockers.length === 0,
    canDisband: usable && isSelfAdmin && lifecycle.disbandingEnabled,
    disbandingBlockers: lifecycle.disbandingBlockers,
    disbandRequest: lifecycle.disbandRequest,
    memberActions: group.memberIds.map((id) => {
      const isAdmin = group.adminIds.includes(id);
      const others = usable && isSelfAdmin && id !== accountIdHex;
      return {
        memberIdHex: id,
        isSelf: id === accountIdHex,
        isAdmin,
        canRemove: others,
        canPromote: others && !isAdmin,
        canDemote: others && isAdmin,
      };
    }),
  };
}

export function snapshotOf(group: FakeGroup, accountIdHex: string, localIds: string[]): GroupConversationSnapshot {
  return {
    details: {
      group: recordOf(group),
      members: membersOf(group, accountIdHex, localIds),
      mlsState: {
        groupIdHex: group.groupIdHex,
        protocolProfile: "current",
        lifecycleState: lifecycleStateOf(group),
        epoch: String(group.epoch),
        memberCount: group.memberIds.length,
        unrecoverable: false,
        requiredAppComponents: [],
        disbandingEnabled: group.lifecycle.disbandingEnabled,
        disbanding: group.lifecycle.disbanding,
        disbandingBlockers: group.lifecycle.disbandingBlockers,
        disbandRequest: group.lifecycle.disbandRequest,
        convergenceParked: group.lifecycle.convergenceParked,
      },
    },
    managementState: managementOf(group, accountIdHex),
  };
}

/** Puts a change on a chat. */
let pictures = 0;
/** A picture MDK has downloaded; each one new. */
const groupPicture = (groupIdHex: string, imageHashHex: string): NonNullable<FakeChat["avatarAsset"]> => {
  pictures += 1;
  return {
    target: groupIdHex,
    reference: imageHashHex,
    availability: "ready",
    acquisition: null,
    contentRevision: String(pictures),
    byteCount: 0,
  };
};

export function applyChange(
  chat: Pick<FakeChat, "row" | "presentation" | "avatarAsset">,
  { row, title, avatarAsset }: FakeGroupChange,
) {
  chat.row = { ...chat.row, ...row };
  if (avatarAsset !== undefined) chat.avatarAsset = avatarAsset;
  if (title !== undefined) chat.presentation = { ...chat.presentation, title: { type: "literal", text: title } };
}
