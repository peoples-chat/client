// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise (shape): whitenoise-mac/whitenoise-mac/DebugSupport/FakeMarmotFixtures.swift.
// The messages of the fake's chats. Every account has its own.
import type {
  ChatListRow,
  ConversationHeader,
  ConversationIdentity,
  ConversationMessage,
  MarkdownBlock,
  MarkdownDocument,
  PresentedChatRow,
} from "../backend";
import { type FakeChat, isLeft, seedChats } from "./chats";
import { fakePeople } from "./fixtures";
import type { FakeSubscriptionState } from "./subscriptions";

export interface FakeConversation {
  row: ChatListRow;
  presentation: PresentedChatRow["presentation"];
  /** Oldest first. */
  messages: ConversationMessage[];
}

/** What tests do with conversations. */
export interface FakeConversations {
  /**
   * Somebody sends a message to the active account's chat, and the open windows follow. Answers its id. The chat list
   * does not change.
   */
  receiveMessage(groupIdHex: string, text: string): string;
  /** A message is no longer kept, as when it disappears by its timer. */
  removeMessage(groupIdHex: string, messageIdHex: string): void;
}

export interface FakeConversationState extends FakeConversations {
  of(accountIdHex: string, groupIdHex: string): FakeConversation | undefined;
  /** Runs `handler` when a conversation changed. */
  onChange(handler: (accountIdHex: string, groupIdHex: string) => void): void;
}

const names = ["Ana", "Ben", "Carla", "Dan", "Ella"];

/** How many messages a chat with a last message has; the long one can be paged. */
const lengths: Record<string, number> = { "Weekend trip": 260, "Book club": 8, Ana: 6 };
const earlier = ["Morning!", "Did you see the plan?", "Yes, looks good", "Thanks", "Shall we call later?", "Fine with me"];

export function createFakeConversations(subscriptions: FakeSubscriptionState): FakeConversationState {
  const accounts = new Map<string, Map<string, FakeConversation>>();
  let received = 0;
  const handlers: ((accountIdHex: string, groupIdHex: string) => void)[] = [];

  function of(accountIdHex: string, groupIdHex: string) {
    let known = accounts.get(accountIdHex);
    if (!known) {
      known = new Map(seedChats(accountIdHex).map((chat) => [chat.row.groupIdHex, seed(chat, accountIdHex)]));
      accounts.set(accountIdHex, known);
    }
    return known.get(groupIdHex);
  }

  function active(groupIdHex: string) {
    const accountIdHex = subscriptions.active()?.accountIdHex;
    const conversation = accountIdHex === undefined ? undefined : of(accountIdHex, groupIdHex);
    if (accountIdHex === undefined || !conversation) throw new Error("the active account has no such chat");
    return { accountIdHex, conversation, changed: () => handlers.forEach((handler) => handler(accountIdHex, groupIdHex)) };
  }

  return {
    of,
    onChange: (handler) => void handlers.push(handler),
    receiveMessage(groupIdHex, text) {
      const { accountIdHex, conversation, changed } = active(groupIdHex);
      const last = conversation.messages.at(-1);
      received += 1;
      const id = messageId(groupIdHex, 0x10000 + received);
      const sender = conversation.presentation.peerId ?? othersOf(accountIdHex)[0] ?? accountIdHex;
      const at = (last?.timeline.timelineAt ?? conversation.row.activitySortAt) + 60;
      conversation.messages = [...conversation.messages, message(id, groupIdHex, sender, accountIdHex, text, at)];
      changed();
      return id;
    },
    removeMessage(groupIdHex, messageIdHex) {
      const { conversation, changed } = active(groupIdHex);
      conversation.messages = conversation.messages.filter(({ timeline }) => timeline.messageIdHex !== messageIdHex);
      changed();
    },
  };
}

const othersOf = (accountIdHex: string) =>
  fakePeople.map((person) => person.accountIdHex).filter((id) => id !== accountIdHex);

const messageId = (groupIdHex: string, number: number) => groupIdHex + number.toString(16).padStart(32, "0");

/** A chat's messages. The last one is the one its row in the list shows. */
function seed({ row, presentation }: FakeChat, accountIdHex: string): FakeConversation {
  const last = row.lastMessage;
  if (!last) return { row, presentation, messages: [] };
  const others = presentation.peerId ? [presentation.peerId] : othersOf(accountIdHex).slice(0, 3);
  const count = lengths[row.title] ?? 3;
  const messages = Array.from({ length: count }, (_, index) => {
    const back = count - 1 - index;
    if (back === 0) return message(last.messageIdHex, row.groupIdHex, last.sender, accountIdHex, last.plaintext, last.timelineAt);
    // The unread ones are others'.
    const own = back >= row.unreadCount && back % 3 === 1;
    const sender = own ? accountIdHex : (others[index % others.length] ?? accountIdHex);
    const text = earlier[index % earlier.length] ?? "";
    return message(messageId(row.groupIdHex, 0x1000 + index), row.groupIdHex, sender, accountIdHex, text, last.timelineAt - back * 240);
  });
  const formatted = row.title === "Book club" ? messages[2] : undefined;
  if (formatted) {
    formatted.timeline.plaintext = "**Friday**, at [the library](https://example.com):\n\n- chapter 3\n- chapter 4";
    formatted.timeline.contentTokens = friday;
  }
  const answered = row.title === "Book club" ? messages[4] : undefined;
  const quoted = messages[3];
  if (answered && quoted) {
    const { messageIdHex, sender, plaintext, contentTokens, kind } = quoted.timeline;
    answered.timeline.replyToMessageIdHex = messageIdHex;
    answered.timeline.replyPreview = {
      messageIdHex,
      replyToMessageIdHex: null,
      sender,
      plaintext,
      contentTokens,
      kind,
      sticker: null,
      media: [],
      deleted: false,
      deletionSource: "unknown",
      invalidationStatus: null,
      thread: null,
    };
    answered.references.replyAuthor = sender;
    const reactor = others[0] ?? accountIdHex;
    answered.references.reactions = {
      totalCount: 2,
      totalKinds: 1,
      items: [{ emoji: "👍", count: 2, reactors: [reactor, accountIdHex], viewerReacted: true, reactionMessageIdHex: null }],
      omittedKinds: 0,
    };
  }
  return { row, presentation, messages };
}

const paragraph = (content: string): MarkdownBlock => ({ type: "paragraph", inlines: [{ type: "text", content }] });

/** The Markdown of text that has none. The fake does not parse. */
const plain = (text: string): MarkdownDocument => ({ blocks: [paragraph(text)], truncated: false, blankLinesBefore: [0] });

const friday: MarkdownDocument = {
  blocks: [
    {
      type: "paragraph",
      inlines: [
        { type: "strong", children: [{ type: "text", content: "Friday" }] },
        { type: "text", content: ", at " },
        {
          type: "link",
          dest: "https://example.com",
          title: null,
          children: [{ type: "text", content: "the library" }],
          classification: "web",
        },
        { type: "text", content: ":" },
      ],
    },
    {
      type: "listBlock",
      kind: { type: "bullet", marker: "-" },
      tight: true,
      items: ["chapter 3", "chapter 4"].map((text) => ({
        blocks: [paragraph(text)],
        checked: null,
        blankLinesBefore: [0],
      })),
    },
  ],
  truncated: false,
  blankLinesBefore: [0, 1],
};

function message(
  messageIdHex: string,
  groupIdHex: string,
  sender: string,
  accountIdHex: string,
  plaintext: string,
  timelineAt: number,
): ConversationMessage {
  return {
    timeline: {
      clientToken: null,
      hasReports: false,
      poll: null,
      messageIdHex,
      sourceMessageIdHex: messageIdHex,
      sourceEpoch: "1",
      retentionSeconds: 0,
      retentionExpiresAt: null,
      direction: sender === accountIdHex ? "sent" : "received",
      groupIdHex,
      sender,
      plaintext,
      contentTokens: plain(plaintext),
      kind: 9,
      tags: [],
      sticker: null,
      timelineAt,
      receivedAt: timelineAt,
      replyToMessageIdHex: null,
      replyPreview: null,
      thread: null,
      media: [],
      groupSystem: null,
      edit: null,
      deleted: false,
      deletionSource: "unknown",
      deletedByMessageIdHex: null,
      invalidationStatus: null,
      recipientConfirmed: false,
      importedFrom: null,
      historyImportProvenance: null,
    },
    references: {
      messageIdHex,
      sender,
      replyAuthor: null,
      mentions: [],
      mentionsTruncated: false,
      replyMentions: [],
      replyMentionsTruncated: false,
      system: null,
      reactions: { totalCount: 0, totalKinds: 0, items: [], omittedKinds: 0 },
    },
  };
}

/** The unread messages are the last ones, as many as the chat's row says. */
export function firstUnread({ row, messages }: FakeConversation): string | null {
  return (row.unreadCount > 0 && messages.at(-row.unreadCount)?.timeline.messageIdHex) || null;
}

/** Everybody the messages refer to. */
export function identitiesOf(messages: ConversationMessage[]): ConversationIdentity[] {
  const ids = messages.flatMap(({ references: { sender, replyAuthor, mentions, replyMentions, reactions } }) => [
    sender,
    replyAuthor,
    ...mentions,
    ...replyMentions,
    ...reactions.items.flatMap((item) => item.reactors),
  ]);
  return [...new Set(ids)]
    .filter((id) => id !== null)
    .sort()
    .map((accountIdHex) => ({
      accountIdHex,
      displayName: names[fakePeople.findIndex((person) => person.accountIdHex === accountIdHex)] ?? "Somebody",
      avatar: { type: "placeholder", stableSeed: accountIdHex, source: "peerFallback" },
      hasCachedProfile: true,
      avatarAsset: null,
    }));
}

/** The header, before the group's live state is there and after. */
export function headerOf({ row, presentation }: FakeConversation, live: boolean): ConversationHeader {
  const left = isLeft(row);
  const usable = live && !left && !row.pendingConfirmation;
  return {
    selected: presentation,
    memberCount: presentation.peerId ? 2 : 4,
    archived: row.archived,
    epoch: live ? "1" : null,
    lifecycle: live ? row.lifecycleState : "recovering",
    disbanding: false,
    unrecoverable: false,
    capabilities: {
      participation: row.pendingConfirmation ? "pendingInvitation" : left ? "left" : "active",
      isSelfAdmin: false,
      isLastAdmin: false,
      canSend: usable,
      canInvite: false,
      canEditGroup: false,
      canLeave: usable,
      requiresSelfDemoteBeforeLeave: false,
      canCancelLeave: false,
      canEnableDisbanding: false,
      canDisband: false,
    },
    avatarAsset: null,
  };
}
