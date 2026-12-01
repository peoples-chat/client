// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise (shape): whitenoise-mac/whitenoise-mac/DebugSupport/FakeMarmotRuntime.swift. What can be
// offered is as in MDK v0.19.0: crates/marmot-app/src/conversation_presentation, as far as the fake needs it.
// The groups of the fake's accounts. Every account has its own: nobody else sees a change.
import type {
  ChatListRow,
  GroupConversationSnapshot,
  GroupManagementState,
  GroupMemberDetails,
  GroupRecord,
  MemberResolutionStatus,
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
}

/** What the chat list and the conversation show of a change. */
export interface FakeGroupChange {
  groupIdHex: string;
  row: Partial<ChatListRow>;
  /** A new title. */
  title?: string | undefined;
  /** The chat, when it is new. */
  created?: FakeChat;
}

/** What tests do with groups. */
export interface FakeGroups {
  /** What becomes of somebody who is to be added. At first all can be but the last of `fakePeople`. */
  setMemberStatus(accountIdHex: string, status: MemberResolutionStatus): void;
}

export interface FakeGroupState extends FakeGroups {
  of(accountIdHex: string): FakeGroup[];
  statusOf(accountIdHex: string): MemberResolutionStatus;
  create(accountIdHex: string, group: Pick<FakeGroup, "name" | "memberIds"> & Partial<FakeGroup>): FakeChat;
  change(accountIdHex: string, groupIdHex: string, change: Partial<FakeGroup>): FakeGroup;
  /** Runs `handler` when a group changed or is new. */
  onChange(handler: (accountIdHex: string, change: FakeGroupChange) => void): void;
}

export function createFakeGroups(): FakeGroupState {
  const accounts = new Map<string, FakeGroup[]>();
  const statuses = new Map<string, MemberResolutionStatus>([[fakePeople.at(-1)?.accountIdHex ?? "", "missingKeyPackage"]]);
  const handlers: ((accountIdHex: string, change: FakeGroupChange) => void)[] = [];
  let created = 0;

  function of(accountIdHex: string) {
    const known = accounts.get(accountIdHex) ?? seedGroups(accountIdHex);
    accounts.set(accountIdHex, known);
    return known;
  }

  const tell = (accountIdHex: string, change: FakeGroupChange) => {
    for (const handler of handlers) handler(accountIdHex, change);
  };

  return {
    of,
    setMemberStatus: (accountIdHex, status) => void statuses.set(accountIdHex, status),
    statusOf: (accountIdHex) => statuses.get(accountIdHex) ?? "selected",
    onChange: (handler) => void handlers.push(handler),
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
        // The chat list's own archiving stays.
        ...(after.archived && !before.archived ? { archived: true } : {}),
      };
      const title = after.name === before.name ? undefined : titleOf(accountIdHex, after);
      tell(accountIdHex, { groupIdHex, row: title === undefined ? row : { ...row, title }, title });
      return after;
    },
  };
}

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
});

const names = seedProfiles();
const nameOf = (id: string) => names.get(id)?.displayName ?? null;

function titleOf(accountIdHex: string, { name, memberIds }: Pick<FakeGroup, "name" | "memberIds">): string {
  if (name !== "") return name;
  const others = memberIds.filter((id) => id !== accountIdHex).map((id) => nameOf(id) ?? "Somebody");
  return others.length > 0 ? others.join(", ") : "Unnamed group";
}

/** The account is an admin of all its groups but the one it was invited to and "Book club"; of "Weekend trip", the only one. */
function seedGroups(accountIdHex: string): FakeGroup[] {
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
    },
    disappearingMessageSecs: group.disappearingMessageSecs,
    archived: group.archived,
    pendingConfirmation: group.invited,
    unrecoverable: false,
    selfMembership: group.membership,
    leaveRequestPending: false,
    leaveRequestedAtMs: null,
    leaveBlocked: false,
    disbanding: false,
    disbandRequest: null,
    disbanded: false,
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
  const usable = isMember && !group.invited;
  const isSelfAdmin = isMember && group.adminIds.includes(accountIdHex);
  const isLastAdmin = isSelfAdmin && group.adminIds.length === 1;
  return {
    myAccountIdHex: accountIdHex,
    isSelfAdmin,
    isLastAdmin,
    canInvite: usable && isSelfAdmin,
    canLeave: usable && !(isLastAdmin && group.memberIds.length > 1),
    requiresSelfDemoteBeforeLeave: false,
    leaveRequestPending: false,
    leaveRequestedAtMs: null,
    leaveBlocked: false,
    canCancelLeave: false,
    lifecycleState: "stable",
    disbandingEnabled: false,
    disbanding: false,
    canEnableDisbanding: usable && isSelfAdmin,
    canDisband: false,
    disbandingBlockers: [],
    disbandRequest: null,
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
        lifecycleState: "stable",
        epoch: String(group.epoch),
        memberCount: group.memberIds.length,
        unrecoverable: false,
        requiredAppComponents: [],
        disbandingEnabled: false,
        disbanding: false,
        disbandingBlockers: [],
        disbandRequest: null,
        convergenceParked: false,
      },
    },
    managementState: managementOf(group, accountIdHex),
  };
}

/** Puts a change on a chat. */
export function applyChange(chat: Pick<FakeChat, "row" | "presentation">, { row, title }: FakeGroupChange) {
  chat.row = { ...chat.row, ...row };
  if (title !== undefined) chat.presentation = { ...chat.presentation, title: { type: "literal", text: title } };
}
