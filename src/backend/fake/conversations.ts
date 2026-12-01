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
  SelectedMessageDraft,
  TimelineReplyPreview,
} from "../backend";
import { type FakeChat, isLeft, seedChats } from "./chats";
import { fakePeople } from "./fixtures";
import { applyChange, type FakeGroupState } from "./groups";
import type { FakeSubscriptionState } from "./subscriptions";

export interface FakeConversation {
  row: ChatListRow;
  presentation: PresentedChatRow["presentation"];
  /** Oldest first. */
  messages: ConversationMessage[];
  draft: SelectedMessageDraft;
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
  /** The last messages of others in the active account's chat are unread, as many as `count`. */
  setUnread(groupIdHex: string, count: number): void;
  /**
   * The next send fails: its message stays, as `local_publish_failed`. `refused`, if not said otherwise: relays refuse it,
   * and its status stays `engineOwned`. `rejected`: it fails before MDK's engine has it.
   */
  failNextSend(how?: FakeSendFailure): void;
  /** While it is held, discarding a failed send answers `stillSending` and changes nothing. */
  holdDiscards(held: boolean): void;
}

export type FakeSendFailure = "refused" | "rejected";

export interface FakeConversationState extends FakeConversations {
  of(accountIdHex: string, groupIdHex: string): FakeConversation | undefined;
  /** Runs `handler` when a conversation changed. */
  onChange(handler: (accountIdHex: string, groupIdHex: string) => void): void;
  /** Changes a conversation, and the open windows follow. */
  change(accountIdHex: string, groupIdHex: string, change: Partial<FakeConversation>): void;
  removeFrom(accountIdHex: string, groupIdHex: string, messageIdHex: string): void;
  /** The account's conversation whose draft has or had the revision. */
  groupOfDraft(accountIdHex: string, revision: string): string | undefined;
  /** Replaces a conversation's draft, which gives it a new revision. */
  setDraft(accountIdHex: string, groupIdHex: string, draft: SelectedMessageDraft["draft"]): SelectedMessageDraft;
  /** Adds the account's own message, not yet published. Answers its id. */
  addOwn(accountIdHex: string, groupIdHex: string, own: OwnMessage): string;
  /** Publishes an own message, or fails to when a test said so. Answers how it failed, if it did. */
  publish(accountIdHex: string, groupIdHex: string, messageIdHex: string): FakeSendFailure | undefined;
  discardsHeld(): boolean;
}

export interface OwnMessage {
  text: string;
  tags: string[][];
  clientToken: string;
  replyTo: string | null;
}

const names = ["Ana", "Ben", "Carla", "Dan", "Ella"];

/** How many messages a chat with a last message has; the long one can be paged. */
const lengths: Record<string, number> = { "Weekend trip": 260, "Book club": 8, Ana: 6 };
const earlier = ["Morning!", "Did you see the plan?", "Yes, looks good", "Thanks", "Shall we call later?", "Fine with me"];

export function createFakeConversations(
  subscriptions: FakeSubscriptionState,
  groups: FakeGroupState,
): FakeConversationState {
  const accounts = new Map<string, Map<string, FakeConversation>>();
  let received = 0;
  /** Whose draft each revision is or was. They are numbered from 1. */
  const revisions: { accountIdHex: string; groupIdHex: string }[] = [];
  const failures: FakeSendFailure[] = [];
  let held = false;
  const handlers: ((accountIdHex: string, groupIdHex: string) => void)[] = [];

  function of(accountIdHex: string, groupIdHex: string) {
    let known = accounts.get(accountIdHex);
    if (!known) {
      known = new Map(seedChats(accountIdHex).map((chat) => [chat.row.groupIdHex, opened(chat, accountIdHex)]));
      accounts.set(accountIdHex, known);
    }
    return known.get(groupIdHex);
  }

  const opened = (chat: FakeChat, accountIdHex: string): FakeConversation => ({
    ...seed(chat, accountIdHex),
    draft: revised(accountIdHex, chat.row.groupIdHex, seedDraft(chat)),
  });

  function revised(accountIdHex: string, groupIdHex: string, draft: SelectedMessageDraft["draft"]): SelectedMessageDraft {
    revisions.push({ accountIdHex, groupIdHex });
    return { revision: String(revisions.length), draft };
  }

  function removeFrom(accountIdHex: string, groupIdHex: string, id: string) {
    const messages = of(accountIdHex, groupIdHex)?.messages ?? [];
    change(accountIdHex, groupIdHex, { messages: messages.filter(({ timeline }) => timeline.messageIdHex !== id) });
  }

  function change(accountIdHex: string, groupIdHex: string, changed: Partial<FakeConversation>) {
    const conversation = of(accountIdHex, groupIdHex);
    if (!conversation) return;
    Object.assign(conversation, changed);
    for (const handler of handlers) handler(accountIdHex, groupIdHex);
  }

  function changeMessage(accountIdHex: string, groupIdHex: string, id: string, timeline: Partial<ConversationMessage["timeline"]>) {
    const messages = of(accountIdHex, groupIdHex)?.messages ?? [];
    change(accountIdHex, groupIdHex, {
      messages: messages.map((message) =>
        message.timeline.messageIdHex === id ? { ...message, timeline: { ...message.timeline, ...timeline } } : message,
      ),
    });
  }

  function active(groupIdHex: string) {
    const accountIdHex = subscriptions.active()?.accountIdHex;
    const conversation = accountIdHex === undefined ? undefined : of(accountIdHex, groupIdHex);
    if (accountIdHex === undefined || !conversation) throw new Error("the active account has no such chat");
    return { accountIdHex, conversation, changed: () => handlers.forEach((handler) => handler(accountIdHex, groupIdHex)) };
  }

  groups.onChange((accountIdHex, change) => {
    const known = of(accountIdHex, change.groupIdHex);
    if (change.created) accounts.get(accountIdHex)?.set(change.groupIdHex, opened(change.created, accountIdHex));
    if (known) applyChange(known, change);
    for (const handler of handlers) handler(accountIdHex, change.groupIdHex);
  });

  return {
    of,
    onChange: (handler) => void handlers.push(handler),
    change,
    removeFrom,
    groupOfDraft(accountIdHex, revision) {
      const place = revisions[Number(revision) - 1];
      return place?.accountIdHex === accountIdHex ? place.groupIdHex : undefined;
    },
    failNextSend: (how = "refused") => void failures.push(how),
    holdDiscards(hold) {
      held = hold;
    },
    discardsHeld: () => held,
    setDraft(accountIdHex, groupIdHex, draft) {
      const selected = revised(accountIdHex, groupIdHex, draft);
      change(accountIdHex, groupIdHex, { draft: selected });
      return selected;
    },
    addOwn(accountIdHex, groupIdHex, { text, tags, clientToken, replyTo }) {
      const conversation = of(accountIdHex, groupIdHex);
      if (!conversation) throw new Error("the account has no such chat");
      received += 1;
      const id = messageId(groupIdHex, 0x10000 + received);
      const at = (conversation.messages.at(-1)?.timeline.timelineAt ?? conversation.row.activitySortAt) + 60;
      const own = message(id, groupIdHex, accountIdHex, accountIdHex, text, at);
      const mentioned = fakePeople.filter(({ npub }) => text.includes(`@${npub}`) || text.includes(`nostr:${npub}`));
      own.references.mentions = mentioned.map((person) => person.accountIdHex);
      const target = conversation.messages.find(({ timeline }) => timeline.messageIdHex === replyTo);
      own.timeline = {
        ...own.timeline,
        clientToken,
        sourceMessageIdHex: null,
        tags: tags.filter(([name]) => name === "emoji").map((values) => ({ values })),
        replyToMessageIdHex: replyTo,
        replyPreview: target ? quote(target) : null,
      };
      own.references.replyAuthor = target?.timeline.sender ?? null;
      change(accountIdHex, groupIdHex, { messages: [...conversation.messages, own] });
      return id;
    },
    publish(accountIdHex, groupIdHex, messageIdHex) {
      const failed = failures.shift();
      changeMessage(
        accountIdHex,
        groupIdHex,
        messageIdHex,
        failed ? { invalidationStatus: "local_publish_failed" } : { sourceMessageIdHex: messageIdHex },
      );
      return failed;
    },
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
    setUnread(groupIdHex, count) {
      const { accountIdHex, conversation } = active(groupIdHex);
      const row = { ...conversation.row, unreadCount: count, hasUnread: count > 0 };
      change(accountIdHex, groupIdHex, { row });
    },
  };
}

const othersOf = (accountIdHex: string) =>
  fakePeople.map((person) => person.accountIdHex).filter((id) => id !== accountIdHex);

const messageId = (groupIdHex: string, number: number) => groupIdHex + number.toString(16).padStart(32, "0");

/** A chat's messages. The last one is the one its row in the list shows. */
function seed({ row, presentation }: FakeChat, accountIdHex: string): Omit<FakeConversation, "draft"> {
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
    answered.timeline.replyToMessageIdHex = quoted.timeline.messageIdHex;
    answered.timeline.replyPreview = quote(quoted);
    answered.references.replyAuthor = quoted.timeline.sender;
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

/** The draft whose text the chat's row in the list shows. */
function seedDraft({ row, preview }: FakeChat): SelectedMessageDraft["draft"] {
  if (preview.type !== "draft") return null;
  const at = row.updatedAt * 1000;
  return {
    groupIdHex: row.groupIdHex,
    content: preview.draft.text,
    replyToMessageIdHex: null,
    mediaAttachments: [],
    createdAtMs: at,
    updatedAtMs: at,
  };
}

/** What an answer shows of the message it answers. */
function quote({ timeline }: ConversationMessage): TimelineReplyPreview {
  const { messageIdHex, sender, plaintext, contentTokens, kind } = timeline;
  return {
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
}

const paragraph = (content: string): MarkdownBlock => ({ type: "paragraph", inlines: [{ type: "text", content }] });

/** The Markdown of text that has none. The fake does not parse. */
export const plain = (text: string): MarkdownDocument => ({ blocks: [paragraph(text)], truncated: false, blankLinesBefore: [0] });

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

/** The unread messages are the last ones of others, as many as the chat's row says. */
export function firstUnread({ row, messages }: FakeConversation): string | null {
  const received = messages.filter(({ timeline }) => timeline.direction === "received");
  return (row.unreadCount > 0 && received.at(-row.unreadCount)?.timeline.messageIdHex) || null;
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
