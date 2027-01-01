// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise (shape): whitenoise-mac/whitenoise-mac/DebugSupport/FakeMarmotFixtures.swift.
// The messages of the fake's chats. Every account has its own.
import type {
  ChatListRow,
  Composer,
  ConversationHeader,
  ConversationIdentity,
  ConversationMessage,
  ConversationReactions,
  GroupManagementState,
  MessageBody,
  PollVote,
  PresentedChatRow,
  SelectedMessageDraft,
  TimelineEditVersion,
  TimelineReplyPreview,
} from "../backend";
import { plainMessageBody as plain, plainRun as run } from "../../features/conversation/messages/plainBody";
import { type FakeChat, isLeft, seedChats as usualChats } from "./chats";
import { fakePeople, webLink } from "./fixtures";
import { applyChange, type FakeGroupState } from "./groups";
import { noActions } from "./content";
import { type BareOutcome, describedOutcome } from "./kinds";
import { orderKeyOf, placed } from "./order";
import { pressed } from "./reactions";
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
  /** The same with anything else a row can have, such as another kind or parsed Markdown. The sender is in `timeline`. */
  receiveEvent(groupIdHex: string, event: FakeEvent): string;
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
  /** Somebody votes in a poll of the active account's chat, and the open windows follow. */
  receivePollVote(groupIdHex: string, pollEventIdHex: string, voterAccountIdHex: string, optionIds: string[]): void;
}

export interface FakeEvent {
  /** Its attachments as a test writes them: what the core tells of each (`Nature`) is told from its type and name. */
  timeline: Partial<Omit<ConversationMessage["timeline"], "media">> & { media?: BareOutcome[] };
  references?: Partial<ConversationMessage["references"]>;
  /** It travelled by radio. */
  radio?: ConversationMessage["radio"];
  /** The row stands for a call that is over (#997). */
  call?: ConversationMessage["call"];
}

export type FakeSendFailure = "refused" | "rejected";

export interface FakeConversationState extends FakeConversations {
  of(accountIdHex: string, groupIdHex: string): FakeConversation | undefined;
  /** Runs `handler` when a conversation changed. */
  onChange(handler: (accountIdHex: string, groupIdHex: string) => void): void;
  /** Changes a conversation, and the open windows follow. */
  change(accountIdHex: string, groupIdHex: string, change: Partial<FakeConversation>): void;
  removeFrom(accountIdHex: string, groupIdHex: string, messageIdHex: string): void;
  /**
   * Messages of the active account's chat expired and are gone. As in MDK, the open windows are not told: they show them
   * until they are opened again. Answers the account.
   */
  expire(groupIdHex: string, messageIdHexes: string[]): string;
  /** The account's conversation whose draft has or had the revision. */
  groupOfDraft(accountIdHex: string, revision: string): string | undefined;
  /** Replaces a conversation's draft, which gives it a new revision. */
  setDraft(accountIdHex: string, groupIdHex: string, draft: SelectedMessageDraft["draft"]): SelectedMessageDraft;
  /** Adds the account's own message, not yet published. Answers its id. */
  addOwn(accountIdHex: string, groupIdHex: string, own: OwnMessage): string;
  /** Publishes an own message, or fails to when a test said so. Answers how it failed, if it did. */
  publish(accountIdHex: string, groupIdHex: string, messageIdHex: string): FakeSendFailure | undefined;
  discardsHeld(): boolean;
  /** Changes a message, and the open windows follow. */
  changeMessage(accountIdHex: string, groupIdHex: string, messageIdHex: string, change: MessageChange): void;
  /** An id for an event that is no message of its own. */
  newId(groupIdHex: string): string;
  /** Replaces a message's text. Answers the edit's id. */
  edit(accountIdHex: string, groupIdHex: string, messageIdHex: string, content: string): string;
  /** The edits of a message, oldest first. */
  editsOf(accountIdHex: string, messageIdHex: string): TimelineEditVersion[];
  /** Votes in a poll. Answers what is wrong with the vote, if anything is. */
  castVote(
    accountIdHex: string,
    groupIdHex: string,
    pollEventIdHex: string,
    voterAccountIdHex: string,
    optionIds: string[],
  ): string | undefined;
  /** In order of their time and then the voter. */
  votesOf(accountIdHex: string, pollEventIdHex: string): PollVote[];
}

export interface MessageChange {
  timeline?: Partial<ConversationMessage["timeline"]>;
  reactions?: ConversationReactions;
  /** It travelled by radio (areas/radio.ts). */
  radio?: ConversationMessage["radio"];
}

export interface OwnMessage {
  text: string;
  tags: string[][];
  clientToken: string | null;
  replyTo: string | null;
}

const names = ["Ana", "Ben", "Carla", "Dan", "Ella"];

/** How many messages a chat with a last message has; the long one can be paged. */
const lengths: Record<string, number> = { "Weekend trip": 260, "Book club": 8, Ana: 6 };
const earlier = ["Morning!", "Did you see the plan?", "Yes, looks good", "Thanks", "Shall we call later?", "Fine with me"];

export function createFakeConversations(
  subscriptions: FakeSubscriptionState,
  groups: FakeGroupState,
  /** The chats an account has at first: the same as the chat list's. */
  seedChats: (accountIdHex: string) => FakeChat[] = usualChats,
): FakeConversationState {
  const accounts = new Map<string, Map<string, FakeConversation>>();
  let received = 0;
  /** Whose draft each revision is or was. They are numbered from 1. */
  const revisions: { accountIdHex: string; groupIdHex: string }[] = [];
  const failures: FakeSendFailure[] = [];
  let held = false;
  /** By account and message. */
  const edits = new Map<string, TimelineEditVersion[]>();
  const votes = new Map<string, PollVote[]>();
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

  function changeMessage(accountIdHex: string, groupIdHex: string, id: string, { timeline, reactions, radio }: MessageChange) {
    const messages = of(accountIdHex, groupIdHex)?.messages ?? [];
    change(accountIdHex, groupIdHex, {
      messages: messages.map((message) =>
        message.timeline.messageIdHex === id
          ? {
              timeline: { ...message.timeline, ...timeline },
              references: reactions ? { ...message.references, reactions } : message.references,
              radio: radio === undefined ? message.radio : radio,
              call: message.call ?? null,
              replies: message.replies,
              threaded: message.threaded,
              outgoing: message.outgoing,
              orderKey: orderKeyOf({ ...message.timeline, ...timeline }),
            }
          : message,
      ),
    });
  }

  function newId(groupIdHex: string) {
    received += 1;
    return messageId(groupIdHex, 0x10000 + received);
  }

  /** When a message sent now expires, as the chat's timer says. */
  function retention(accountIdHex: string, groupIdHex: string) {
    const group = groups.of(accountIdHex).find((known) => known.groupIdHex === groupIdHex);
    const retentionSeconds = group?.disappearingMessageSecs ?? 0;
    const now = Math.floor(Date.now() / 1000);
    return { retentionSeconds, retentionExpiresAt: retentionSeconds > 0 ? now + retentionSeconds : null };
  }

  const castVote: FakeConversationState["castVote"] = (accountIdHex, groupIdHex, pollId, voterAccountIdHex, optionIds) => {
    const row = of(accountIdHex, groupIdHex)?.messages.find(({ timeline }) => timeline.messageIdHex === pollId)?.timeline;
    const poll = row?.deleted ? null : row?.poll;
    if (!poll) return "poll was not found";
    const now = Math.floor(Date.now() / 1000);
    if (!poll.open || (poll.endsAt !== null && now > poll.endsAt)) return "poll is closed";
    const most = poll.pollType === "singleChoice" ? 1 : poll.options.length;
    const known = optionIds.every((id) => poll.options.some((option) => option.id === id));
    if (optionIds.length < 1 || optionIds.length > most || !known || new Set(optionIds).size < optionIds.length) {
      return "poll response contains an invalid selection";
    }
    const key = `${accountIdHex} ${pollId}`;
    const others = (votes.get(key) ?? []).filter((vote) => vote.voterAccountIdHex !== voterAccountIdHex);
    const all = [...others, { voterAccountIdHex, optionIds, votedAt: now }];
    all.sort((a, b) => a.votedAt - b.votedAt || (a.voterAccountIdHex < b.voterAccountIdHex ? -1 : 1));
    votes.set(key, all);
    changeMessage(accountIdHex, groupIdHex, pollId, {
      timeline: {
        poll: {
          ...poll,
          participants: all.length,
          localSelection: all.find((vote) => vote.voterAccountIdHex === accountIdHex)?.optionIds ?? [],
          options: poll.options.map((option) => ({
            ...option,
            votes: all.filter((vote) => vote.optionIds.includes(option.id)).length,
          })),
        },
      },
    });
    return undefined;
  };

  function active(groupIdHex: string) {
    const accountIdHex = subscriptions.active()?.accountIdHex;
    const conversation = accountIdHex === undefined ? undefined : of(accountIdHex, groupIdHex);
    if (accountIdHex === undefined || !conversation) throw new Error("the active account has no such chat");
    return { accountIdHex, conversation, changed: () => handlers.forEach((handler) => handler(accountIdHex, groupIdHex)) };
  }

  groups.onChange((accountIdHex, change) => {
    const known = of(accountIdHex, change.groupIdHex);
    if (change.created) accounts.get(accountIdHex)?.set(change.groupIdHex, opened(change.created, accountIdHex));
    if (change.removed) accounts.get(accountIdHex)?.delete(change.groupIdHex);
    else if (known) applyChange(known, change);
    for (const handler of handlers) handler(accountIdHex, change.groupIdHex);
  });

  return {
    of,
    onChange: (handler) => void handlers.push(handler),
    change,
    changeMessage,
    newId,
    castVote,
    votesOf: (accountIdHex, pollId) => votes.get(`${accountIdHex} ${pollId}`) ?? [],
    receivePollVote(groupIdHex, pollId, voterAccountIdHex, optionIds) {
      const wrong = castVote(active(groupIdHex).accountIdHex, groupIdHex, pollId, voterAccountIdHex, optionIds);
      if (wrong !== undefined) throw new Error(wrong);
    },
    edit(accountIdHex, groupIdHex, id, content) {
      const target = of(accountIdHex, groupIdHex)?.messages.find(({ timeline }) => timeline.messageIdHex === id);
      const key = `${accountIdHex} ${id}`;
      const before = edits.get(key) ?? [];
      const version: TimelineEditVersion = {
        messageIdHex: newId(groupIdHex),
        editedAt: (target?.timeline.timelineAt ?? 0) + before.length + 1,
        plaintext: content,
      };
      edits.set(key, [...before, version]);
      changeMessage(accountIdHex, groupIdHex, id, {
        timeline: {
          plaintext: content,
          body: plain(content),
          edit: {
            editCount: before.length + 1,
            latestEditMessageIdHex: version.messageIdHex,
            editedAt: version.editedAt,
          },
        },
      });
      return version.messageIdHex;
    },
    editsOf: (accountIdHex, id) => edits.get(`${accountIdHex} ${id}`) ?? [],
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
      const id = newId(groupIdHex);
      const at = (conversation.messages.at(-1)?.timeline.timelineAt ?? conversation.row.activitySortAt) + 60;
      const own = message(id, groupIdHex, accountIdHex, accountIdHex, text, at);
      const mentioned = fakePeople.filter(({ npub }) => text.includes(`@${npub}`) || text.includes(`nostr:${npub}`));
      own.references.mentions = mentioned.map((person) => person.accountIdHex);
      const target = conversation.messages.find(({ timeline }) => timeline.messageIdHex === replyTo);
      own.timeline = {
        ...own.timeline,
        ...retention(accountIdHex, groupIdHex),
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
        { timeline: failed ? { invalidationStatus: "local_publish_failed" } : { sourceMessageIdHex: messageIdHex } },
      );
      return failed;
    },
    receiveMessage(groupIdHex, text) {
      const { accountIdHex, conversation, changed } = active(groupIdHex);
      const last = conversation.messages.at(-1);
      const id = newId(groupIdHex);
      const sender = conversation.presentation.peerId ?? othersOf(accountIdHex)[0] ?? accountIdHex;
      const at = (last?.timeline.timelineAt ?? conversation.row.activitySortAt) + 60;
      const incoming = message(id, groupIdHex, sender, accountIdHex, text, at);
      incoming.timeline = { ...incoming.timeline, ...retention(accountIdHex, groupIdHex) };
      conversation.messages = [...conversation.messages, incoming];
      changed();
      return id;
    },
    receiveEvent(groupIdHex, { timeline, references, radio = null, call = null }) {
      const { accountIdHex, conversation, changed } = active(groupIdHex);
      const last = conversation.messages.at(-1);
      const id = newId(groupIdHex);
      const sender = timeline.sender ?? conversation.presentation.peerId ?? othersOf(accountIdHex)[0] ?? accountIdHex;
      const at = (last?.timeline.timelineAt ?? conversation.row.activitySortAt) + 60;
      const event = message(id, groupIdHex, sender, accountIdHex, timeline.plaintext ?? "", at);
      conversation.messages = [
        ...conversation.messages,
        placed({
          timeline: { ...event.timeline, ...timeline, media: (timeline.media ?? event.timeline.media).map(describedOutcome) },
          references: { ...event.references, ...references },
          radio,
          call,
          replies: 0,
          threaded: false,
          outgoing: null,
          orderKey: "",
        }),
      ];
      changed();
      return id;
    },
    expire(groupIdHex, messageIdHexes) {
      const { accountIdHex, conversation } = active(groupIdHex);
      const gone = new Set(messageIdHexes);
      conversation.messages = conversation.messages.filter(({ timeline }) => !gone.has(timeline.messageIdHex));
      return accountIdHex;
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
    formatted.timeline.body = friday;
  }
  const answered = row.title === "Book club" ? messages[4] : undefined;
  const quoted = messages[3];
  if (answered && quoted) {
    answered.timeline.replyToMessageIdHex = quoted.timeline.messageIdHex;
    answered.timeline.replyPreview = quote(quoted);
    answered.references.replyAuthor = quoted.timeline.sender;
    const reactor = others[0] ?? accountIdHex;
    answered.references.reactions = pressed({
      totalCount: 2,
      totalKinds: 1,
      items: [{ emoji: "👍", count: 2, reactors: [reactor, accountIdHex], viewerReacted: true, reactionMessageIdHex: null }],
      omittedKinds: 0,
    });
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
export function quote({ timeline }: ConversationMessage): TimelineReplyPreview {
  const { messageIdHex, sender, plaintext, body, kind } = timeline;
  return {
    messageIdHex,
    replyToMessageIdHex: null,
    sender,
    plaintext,
    body,
    kind,
    content: timeline.content,
    sticker: null,
    media: [],
    deleted: false,
    deletionSource: "unknown",
    invalidationStatus: null,
    thread: null,
  };
}

/** The fake does not parse: a text is a body with no looks (`plain`), and this one is written out. */
const friday: MessageBody = {
  ...plain(""),
  blocks: [
    { type: "paragraph", runs: [{ ...run("Friday"), bold: true }, run(", at "), { ...run("the library"), link: 0 }, run(":")] },
    {
      type: "list",
      tight: true,
      items: ["chapter 3", "chapter 4"].map((text) => ({ marker: { type: "bullet" }, blocks: plain(text).blocks })),
    },
  ],
  links: [webLink("https://example.com")],
  previewLinks: ["https://example.com/"],
};

export function message(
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
      body: plain(plaintext),
      kind: 9,
      tags: [],
      // As the core says it: `viewed` (./content.ts) says it again when a window or a page is sent.
      content: { type: "text" },
      textRuns: null,
      emojiPictures: [],
      quotesInThread: false,
      mine: sender === accountIdHex,
      delivery: sender === accountIdHex ? "sent" : "received",
      actions: noActions,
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
    // The fake back end has no radio.
    radio: null,
    call: null,
    // A window counts them (./threads.ts).
    replies: 0,
    threaded: false,
    outgoing: null,
    orderKey: orderKeyOf({ sourceMessageIdHex: messageIdHex, sourceEpoch: "1", content: { type: "text" }, timelineAt, messageIdHex }),
  };
}

/** The unread messages are the last ones of others, as many as the chat's row says. */
export function firstUnread({ row, messages }: FakeConversation): string | null {
  const received = messages.filter(({ timeline }) => timeline.direction === "received");
  return (row.unreadCount > 0 && received.at(-row.unreadCount)?.timeline.messageIdHex) || null;
}

/** Everybody the messages refer to, as the account calls them first (`given`, by id in lowercase). */
export function identitiesOf(
  messages: ConversationMessage[],
  given: ReadonlyMap<string, string> = new Map(),
): ConversationIdentity[] {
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
      displayName:
        given.get(accountIdHex.toLowerCase()) ??
        names[fakePeople.findIndex((person) => person.accountIdHex === accountIdHex)] ??
        "Somebody",
      nickname: given.get(accountIdHex.toLowerCase()) ?? null,
      avatar: { type: "placeholder", stableSeed: accountIdHex, source: "peerFallback" },
      hasCachedProfile: true,
      avatarAsset: null,
    }));
}

/**
 * The header, before the group's live state is there and after. Who is an admin is known after. `memberCount`: the
 * group's roster, as MDK counts it with the account in it; without one, a direct chat's two or a group's four.
 */
export function headerOf(
  { row, presentation }: FakeConversation,
  live: boolean,
  management: GroupManagementState | null,
  memberCount?: number,
): ConversationHeader {
  const left = isLeft(row);
  const admin = live && !left ? management : null;
  const usable = live && !left && !row.pendingConfirmation;
  const capabilities: ConversationHeader["capabilities"] = {
    participation: row.pendingConfirmation ? "pendingInvitation" : left ? "left" : "active",
    isSelfAdmin: admin?.isSelfAdmin ?? false,
    isLastAdmin: admin?.isLastAdmin ?? false,
    canSend: usable,
    canInvite: false,
    canEditGroup: false,
    canLeave: usable,
    requiresSelfDemoteBeforeLeave: admin?.requiresSelfDemoteBeforeLeave ?? false,
    canCancelLeave: false,
    canEnableDisbanding: false,
    canDisband: false,
    canModerate: (admin?.isSelfAdmin ?? false) && presentation.peerId === null,
  };
  const lifecycle = live ? row.lifecycleState : "recovering";
  return {
    selected: presentation,
    memberCount: memberCount ?? (presentation.peerId ? 2 : 4),
    archived: row.archived,
    epoch: live ? "1" : null,
    lifecycle,
    disbanding: false,
    unrecoverable: false,
    capabilities,
    composer: composerOf(capabilities, row.pendingConfirmation, live, lifecycle, false, false),
    avatarAsset: null,
  };
}

/** As core/crates/domain/src/conversation/window.rs says whether something can be written. */
export function composerOf(
  { participation, canSend }: ConversationHeader["capabilities"],
  pendingConfirmation: boolean,
  live: boolean,
  lifecycle: ConversationHeader["lifecycle"],
  disbanding: boolean,
  unrecoverable: boolean,
): Composer {
  if (pendingConfirmation || participation === "pendingInvitation") return { state: "invitation" };
  if (canSend) return { state: "open" };
  const closed = (reason: Extract<Composer, { state: "closed" }>["reason"]): Composer => ({ state: "closed", reason });
  if (participation === "disbanded" || (live && lifecycle === "disbanded")) return closed("ended");
  if (disbanding) return closed("ending");
  if (participation === "leaving") return closed("leaving");
  if (unrecoverable) return closed("rejoinRequired");
  if (participation === "left") return closed("left");
  return participation === "active" ? { state: "gettingReady" } : closed("inactive");
}
