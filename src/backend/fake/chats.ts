// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise (shape): whitenoise-mac/whitenoise-mac/DebugSupport/FakeMarmotFixtures.swift. The views and
// filters are those of MDK v0.19.0: crates/storage-sqlite/src/app/chat_list/query.rs.
// The chats the fake knows, and MDK's rules for which of them a query finds.
import type {
  ChatAction,
  ChatListCondition,
  ChatListFilterNode,
  ChatListMessagePreview,
  ChatListQueryError,
  ChatListRow,
  ChatListRowActions,
  ChatListView,
  ChatListViewQuery,
  PresentedChatRow,
  RowOffer,
} from "../backend";
import { fakePeople } from "./fixtures";
import { nobody, type RowNames, saidOf } from "./saying";

/** A chat before MDK's read-time facts: mutes that ended, pin positions and actions are worked out when it is read. */
export interface FakeChat {
  row: ChatListRow;
  presentation: PresentedChatRow["presentation"];
  preview: PresentedChatRow["preview"];
  /** The group's picture, once one is set. */
  avatarAsset?: PresentedChatRow["avatarAsset"];
}

const groupId = (number: number) => number.toString(16).padStart(32, "0");

/** 2 March 2026, 09:30 UTC. */
const start = 1_772_443_800;

type Seed = { title: string; peer?: number; text?: string; agoMinutes: number; row?: Partial<ChatListRow> } & (
  | { preview?: undefined }
  | { preview: PresentedChatRow["preview"] }
);

/** The chats an account has at first, each with a new state. */
export function seedChats(accountIdHex: string): FakeChat[] {
  const others = fakePeople.map((person) => person.accountIdHex).filter((id) => id !== accountIdHex);
  const seeds: Seed[] = [
    { title: "Weekend trip", text: "Who brings the tent?", agoMinutes: 400, row: { pinned: true, pinnedPosition: 0 } },
    { title: "Ana", peer: 0, text: "See you at eight", agoMinutes: 5, row: { unreadCount: 2, hasUnread: true } },
    {
      title: "Book club",
      text: "The next one is on Friday",
      agoMinutes: 30,
      row: { unreadCount: 3, hasUnread: true, unreadMentionCount: 1, unreadMention: true },
    },
    {
      title: "Ben",
      peer: 1,
      text: "On my way",
      agoMinutes: 60,
      preview: {
        type: "draft",
        draft: { text: "I will be a bit", textTruncated: false, attachmentCount: 0, attachmentKind: null },
      },
    },
    { title: "Neighbours", text: "The lift works again", agoMinutes: 90, row: { muted: true } },
    {
      title: "Choir",
      agoMinutes: 120,
      row: { pendingConfirmation: true },
      preview: { type: "invitation" },
    },
    { title: "Old flat", text: "Thanks for everything", agoMinutes: 9000, row: { archived: true } },
    { title: "Running group", text: "Tomorrow at seven", agoMinutes: 12_000, row: { selfMembership: "left" } },
  ];
  return seeds.map((seed, index) => fakeChat(seed, index, accountIdHex, others));
}

/** The `number`th chat made in the fake, each later than the last and than those there were at first. */
export function newChat(accountIdHex: string, number: number, title: string, groupName: string, peerId: string | null) {
  const others = fakePeople.map((person) => person.accountIdHex).filter((id) => id !== accountIdHex);
  const peer = peerId === null ? undefined : others.indexOf(peerId);
  return fakeChat({ title, peer, agoMinutes: -number, row: { groupName } }, 0xfff + number, accountIdHex, others);
}

function fakeChat(seed: Seed,index: number, accountIdHex: string, others: string[]): FakeChat {
  const id = groupId(index + 1);
  const peerId = seed.peer === undefined ? null : (others[seed.peer] ?? null);
  const at = start - seed.agoMinutes * 60;
  const lastMessage: ChatListMessagePreview | null =
    seed.text === undefined
      ? null
      : {
          groupSystem: null,
          messageIdHex: id.repeat(2),
          sender: peerId ?? others[2] ?? accountIdHex,
          senderDisplayName: peerId ? seed.title : "Carla",
          plaintext: seed.text,
          kind: 9,
          sticker: null,
          timelineAt: at,
          retentionSeconds: 0,
          retentionExpiresAt: null,
          deleted: false,
          deletionSource: "unknown",
          attachmentKind: null,
          attachmentCount: 0,
          deliveryState: "notApplicable",
          // The fake back end has no radio.
          radio: null,
        };
  const row: ChatListRow = {
    groupIdHex: id,
    pinned: false,
    pinnedPosition: null,
    archived: false,
    pendingConfirmation: false,
    lifecycleState: "stable",
    disbanding: false,
    disbandRequest: null,
    title: seed.title,
    groupName: peerId ? "" : seed.title,
    avatarUrl: null,
    avatar: null,
    lastMessage,
    unreadCount: 0,
    hasUnread: false,
    manuallyMarkedUnread: false,
    unreadMentionCount: 0,
    unreadMention: false,
    firstUnreadMessageIdHex: seed.row?.hasUnread && lastMessage ? lastMessage.messageIdHex : null,
    lastReadMessageIdHex: null,
    lastReadTimelineAt: null,
    conversationCreatedAt: at - 86_400,
    activitySortAt: at,
    updatedAt: at,
    selfMembership: "member",
    conversationKind: peerId ? "direct" : "group",
    muted: false,
    mutedUntilMs: null,
    leaveRequestPending: false,
    leaveRequestedAtMs: null,
    leaveBlocked: false,
    ...seed.row,
  };
  const titleSource = peerId ? "peerProfile" : "group";
  return {
    row,
    preview: seed.preview ?? { type: lastMessage ? "message" : "empty" },
    presentation: {
      title: { type: "literal", text: seed.title },
      avatar: { type: "placeholder", stableSeed: peerId ?? id, source: peerId ? "peerFallback" : "groupFallback" },
      titleSource,
      avatarSource: peerId ? "peerFallback" : "groupFallback",
      peerId,
      resolution: "cached",
    },
  };
}

export const isLeft = (row: ChatListRow) =>
  row.selfMembership !== "member" || row.leaveRequestPending || row.disbanding || row.lifecycleState === "disbanded";

const showsUnread = (row: ChatListRow) =>
  !row.pendingConfirmation && !isLeft(row) && (row.hasUnread || row.manuallyMarkedUnread);

const views: Record<ChatListView, (row: ChatListRow) => boolean> = {
  chats: (row) => !row.archived && !isLeft(row),
  unread: (row) => !row.archived && showsUnread(row),
  archived: (row) => row.archived && !isLeft(row),
  left: isLeft,
};

const conditions: Record<ChatListCondition, (chat: FakeChat) => boolean> = {
  active: ({ row }) => !row.archived && !isLeft(row),
  archived: ({ row }) => row.archived && !isLeft(row),
  left: ({ row }) => isLeft(row),
  pendingInvite: ({ row }) => row.pendingConfirmation && !isLeft(row),
  unread: ({ row }) => showsUnread(row),
  manualUnread: ({ row }) => showsUnread(row) && row.manuallyMarkedUnread,
  mention: ({ row }) => showsUnread(row) && row.unreadMention,
  pinned: ({ row }) => row.pinned,
  pendingLeave: ({ row }) => row.leaveRequestPending,
  disbanding: ({ row }) => row.disbanding,
  hasDraft: ({ preview }) => preview.type === "draft",
  pendingSend: ({ row }) => row.lastMessage?.deliveryState === "pending",
  failedSend: ({ row }) => row.lastMessage?.deliveryState === "failed",
  direct: ({ row }) => row.conversationKind === "direct",
  group: ({ row }) => row.conversationKind === "group",
  muted: ({ row }) => row.muted,
};

/** Why MDK would refuse the query, if it would. */
export function queryRefusal({ filter }: ChatListViewQuery, inWindow: boolean): ChatListQueryError | undefined {
  if (filter.length > 64) return "tooManyNodes";
  const depths = new Map<number, number>([[0, 1]]);
  for (const [index, node] of filter.entries()) {
    for (const child of childrenOf(node)) {
      if (child >= filter.length) return "childOutOfRange";
      if (child <= index) return "childNotAfterParent";
      if (depths.has(child)) return "sharedChild";
      depths.set(child, (depths.get(index) ?? 1) + 1);
    }
  }
  if (depths.size < filter.length) return "unreachableNode";
  if (Math.max(...depths.values()) > 8) return "tooDeep";
  const ids = filter.flatMap((node) => (node.type === "groupIds" ? node.groupIds : []));
  if (ids.length > 500) return "tooManyGroupIds";
  const texts = filter.flatMap((node) => (node.type === "text" || node.type === "messageText" ? [node.text] : []));
  if (new TextEncoder().encode(texts.join("")).length > 1024) return "textTooLong";
  if (inWindow && filter.some((node) => node.type === "messageText")) return "messageTextInWindow";
  return undefined;
}

function childrenOf(node: ChatListFilterNode): number[] {
  if (node.type === "all" || node.type === "any") return node.children;
  return node.type === "not" ? [node.child] : [];
}

/** Whether a chat is in the query's view and passes its filter. Of a chat's messages the fake knows the last. */
export function matches(chat: FakeChat, { view, filter }: ChatListViewQuery): boolean {
  const passes = (index: number): boolean => {
    const node = filter[index];
    switch (node?.type) {
      case undefined:
        return true;
      case "all":
        return node.children.every(passes);
      case "any":
        return node.children.some(passes);
      case "not":
        return !passes(node.child);
      case "condition":
        return conditions[node.condition](chat);
      case "groupIds":
        return node.groupIds.some((id) => id.trim().toLowerCase() === chat.row.groupIdHex);
      case "text":
        return contains([chat.row.title, chat.row.groupName], node.text);
      case "messageText":
        return contains([chat.row.lastMessage?.plaintext ?? ""], node.text);
    }
  };
  return views[view](chat.row) && passes(0);
}

function contains(texts: string[], text: string): boolean {
  const needle = text.trim().toLowerCase();
  return needle !== "" && texts.some((value) => value.toLowerCase().includes(needle));
}

/** The name the note to self is stored with (the core's `NOTE_TO_SELF_NAME`). */
export const noteToSelfName = "Note to self";

/** Pinned chats first, in their order; then the latest activity. */
export function inListOrder(chats: FakeChat[]): FakeChat[] {
  const position = ({ row }: FakeChat) => row.pinnedPosition ?? Number.POSITIVE_INFINITY;
  return [...chats].sort(
    (a, b) =>
      (position(a) === position(b) ? 0 : position(a) - position(b)) ||
      b.row.activitySortAt - a.row.activitySortAt ||
      (a.row.groupIdHex < b.row.groupIdHex ? -1 : 1),
  );
}

/**
 * The chat as a window shows it: no badge for an invitation, nor in the view of left chats. `noteToSelf`: as the core's
 * `notes.rs`, whether it is the account's note to self; `names`, as the account names people.
 */
export function presented(
  { row, presentation, preview, avatarAsset = null }: FakeChat,
  view?: ChatListView,
  noteToSelf = false,
  names: RowNames = nobody,
): PresentedChatRow {
  const suppressed = row.pendingConfirmation || view === "left";
  const shown = {
    row: suppressed
      ? {
          ...row,
          unreadCount: 0,
          unreadMentionCount: 0,
          hasUnread: false,
          unreadMention: false,
          manuallyMarkedUnread: false,
          firstUnreadMessageIdHex: null,
        }
      : row,
    presentation,
    preview,
    actions: actionsOf(row),
    avatarAsset,
    noteToSelf,
    offer: offerOf(actionsOf(row), row, noteToSelf),
  };
  return { ...shown, ...saidOf(shown, names) };
}

/** The order of the design's sheet, as the core's `offer.rs` has it. */
const menuOrder: ChatAction[] = ["pin", "unpin", "mute", "unmute", "read", "unread", "archive", "unarchive", "leave", "delete"];

/** As the core's `RowOffer::of`: a chat of two is deleted and not left, and the note to self is not left. */
function offerOf(actions: ChatListRowActions, row: ChatListRow, noteToSelf: boolean): RowOffer {
  const chosen = (candidates: [boolean, ChatAction][]) => candidates.flatMap(([may, action]) => (may ? [action] : []));
  const direct = row.conversationKind === "direct";
  const leaves = actions.canStartLeave && !row.leaveRequestPending;
  const leading = chosen([
    [actions.canMarkRead, "read"],
    [actions.canMarkUnread, "unread"],
    [actions.canPin, "pin"],
    [actions.canUnpin, "unpin"],
  ]);
  const trailing = chosen([
    [actions.canRestore, "unarchive"],
    [actions.canMute || actions.canUnmute, row.muted ? "unmute" : "mute"],
    [leaves && !direct && !noteToSelf, "leave"],
    [actions.canDeleteLocal || (leaves && direct), "delete"],
    [actions.canArchive, "archive"],
  ]);
  const menu = menuOrder.filter((action) => leading.includes(action) || trailing.includes(action));
  return { leading, trailing, menu };
}

function actionsOf(row: ChatListRow): ChatListRowActions {
  const left = isLeft(row);
  const usable = !left && !row.pendingConfirmation;
  const unread = showsUnread(row);
  return {
    canMarkRead: usable && unread,
    canMarkUnread: usable && !unread,
    canPin: !left && !row.archived && !row.pinned,
    canUnpin: row.pinned,
    canMute: usable && !row.muted,
    canUnmute: usable && row.muted,
    canArchive: !row.archived,
    canRestore: row.archived,
    canStartLeave: usable,
    canDeleteLocal: row.selfMembership !== "member" || row.lifecycleState === "disbanded",
  };
}
