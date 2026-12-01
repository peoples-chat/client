// SPDX-License-Identifier: AGPL-3.0-only
// Chats for the tests of the list: the design's people (m-chats), and as many more as a test needs.
import type { ChatListMessagePreview, ChatListRow, PresentedChatRow } from "../../backend/backend";
import { type FakeChat, presented, seedChats } from "../../backend/fake/chats";

type Message = Partial<ChatListMessagePreview>;

export interface ChatSeed {
  title: string;
  direct?: boolean;
  /** The last message; a text alone is a message of somebody else. */
  message?: string | Message | null;
  row?: Partial<ChatListRow>;
  preview?: PresentedChatRow["preview"];
  presentation?: Partial<PresentedChatRow["presentation"]>;
}

export const chatId = (number: number) => number.toString(16).padStart(32, "0");

/** The chat number `number`, from 1, its last message `agoMs` before `now`. */
export function fakeChat(seed: ChatSeed, number: number, now = Date.now(), agoMs = number * 60_000): FakeChat {
  const id = chatId(number);
  const peer = number.toString(16).padStart(64, "0");
  const [model] = seedChats("");
  if (!model?.row.lastMessage) throw new Error("The fake has no chats");
  const at = Math.floor((now - agoMs) / 1000);
  const given: Message | null = typeof seed.message === "string" ? { plaintext: seed.message } : (seed.message ?? null);
  const lastMessage: ChatListMessagePreview | null = given && {
    ...model.row.lastMessage,
    messageIdHex: id.repeat(2),
    sender: peer,
    senderDisplayName: seed.direct ? seed.title : "Mor",
    timelineAt: at,
    ...given,
  };
  return {
    row: {
      ...model.row,
      groupIdHex: id,
      pinned: false,
      pinnedPosition: null,
      title: seed.title,
      groupName: seed.direct ? "" : seed.title,
      lastMessage,
      conversationCreatedAt: at,
      activitySortAt: at,
      updatedAt: at,
      conversationKind: seed.direct ? "direct" : "group",
      ...seed.row,
    },
    preview: seed.preview ?? { type: lastMessage ? "message" : "empty" },
    presentation: {
      title: { type: "literal", text: seed.title },
      avatar: { type: "placeholder", stableSeed: seed.direct ? peer : id, source: seed.direct ? "peerFallback" : "groupFallback" },
      titleSource: seed.direct ? "peerProfile" : "group",
      avatarSource: seed.direct ? "peerFallback" : "groupFallback",
      peerId: seed.direct ? peer : null,
      resolution: "cached",
      ...seed.presentation,
    },
  };
}

export const shownChat = (seed: ChatSeed, number = 1) => presented(fakeChat(seed, number));

const unread = (count: number): Partial<ChatListRow> => ({ unreadCount: count, hasUnread: true });
const DAY = 24 * 60 * 60_000;

/** The rows of m-chats that White Noise has too, and one of each other state. */
export function designChats(now = Date.now()): FakeChat[] {
  const seeds: [ChatSeed, number][] = [
    [
      {
        title: "Astrid Holm",
        direct: true,
        message: "Flashed it last night. Same preset as the rest of the network.",
        row: { pinned: true, pinnedPosition: 0 },
      },
      4 * 60_000,
    ],
    [{ title: "Familien", message: "Dinner at ours on Sunday?", row: unread(2) }, 25 * 60_000],
    [
      {
        title: "Karen Winther",
        direct: true,
        message: null,
        row: { pendingConfirmation: true },
        preview: { type: "invitation" },
      },
      40 * 60_000,
    ],
    [{ title: "Jonas Kjær", direct: true, message: "Thanks for the lift yesterday.", row: { muted: true } }, 50 * 60_000],
    [
      {
        title: "Lars Bak",
        direct: true,
        message: "Are you coming?",
        preview: {
          type: "draft",
          draft: { text: "I will be a bit late", textTruncated: false, attachmentCount: 0, attachmentKind: null },
        },
      },
      1 * DAY,
    ],
    [
      { title: "Sofie Lund", direct: true, message: { plaintext: "", attachmentKind: "audio", attachmentCount: 1 } },
      2 * DAY,
    ],
    [
      {
        title: "Mikkel Østergaard",
        direct: true,
        message: { plaintext: "", attachmentKind: "photo", attachmentCount: 1 },
        row: { manuallyMarkedUnread: true },
      },
      3 * DAY,
    ],
    [{ title: "The neighbours of the whole northern harbour", message: "The lift works again", row: unread(120) }, 4 * DAY],
    [{ title: "Old flat", message: "Thanks for everything", row: { archived: true } }, 20 * DAY],
    [{ title: "Running group", message: "Tomorrow at seven", row: { selfMembership: "left" } }, 30 * DAY],
    [{ title: "Book club", message: "The next one is on Friday", row: { selfMembership: "removed" } }, 400 * DAY],
  ];
  return seeds.map(([seed, agoMs], index) => fakeChat(seed, index + 1, now, agoMs));
}

/** `count` groups, the newest first. */
export const manyChats = (count: number, now = Date.now()): FakeChat[] =>
  Array.from({ length: count }, (_, index) =>
    fakeChat({ title: `Group ${index + 1}`, message: `Message ${index + 1}` }, index + 1, now),
  );
