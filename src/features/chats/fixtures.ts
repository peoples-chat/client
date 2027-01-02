// SPDX-License-Identifier: AGPL-3.0-only
// Chats for the tests of the list: the design's people (m-chats), and as many more as a test needs.
import type { AvatarAsset, ChatListMessagePreview, ChatListRow, PresentedChatRow } from "../../backend/backend";
import { type FakeChat, presented, seedChats } from "../../backend/fake/chats";
import type { RowNames } from "../../backend/fake/saying";

type Message = Partial<ChatListMessagePreview>;

export interface ChatSeed {
  title: string;
  direct?: boolean;
  /** The last message; a text alone is a message of somebody else. */
  message?: string | Message | null;
  row?: Partial<ChatListRow>;
  preview?: PresentedChatRow["preview"];
  presentation?: Partial<PresentedChatRow["presentation"]>;
  /** The picture MDK keeps for the chat, in whatever state. */
  avatarAsset?: PresentedChatRow["avatarAsset"];
}

/** A picture of a chat as MDK reports it: fetched unless said otherwise. */
export function fakeAvatarAsset(target: string, change: Partial<AvatarAsset> = {}): AvatarAsset {
  return {
    target,
    reference: `ref-${target}`,
    availability: "ready",
    acquisition: null,
    contentRevision: "1",
    byteCount: 2048,
    ...change,
  };
}

/** One that MDK has not fetched, and that nothing has asked for. */
export const missingAvatarAsset = (target: string) =>
  fakeAvatarAsset(target, { reference: null, availability: "missing", acquisition: "idle", contentRevision: "0", byteCount: 0 });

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
    ...(seed.avatarAsset !== undefined && { avatarAsset: seed.avatarAsset }),
  };
}

/**
 * The same chats with pictures, in every state a row can be in: the first two have one MDK has fetched (a person and a
 * group), the fourth one that only the profile names, the fifth one MDK has not fetched yet. The rest keep initials.
 */
export function withPictures(chats: FakeChat[]): FakeChat[] {
  return chats.map((chat, index): FakeChat => {
    const target = chat.row.groupIdHex;
    if (index < 2) return { ...chat, avatarAsset: fakeAvatarAsset(target) };
    if (index === 3) {
      const avatar = { type: "remoteImage" as const, url: `https://pictures.example/${target}.jpg`, cacheKey: target };
      return { ...chat, presentation: { ...chat.presentation, avatar } };
    }
    return index === 4 ? { ...chat, avatarAsset: missingAvatarAsset(target) } : chat;
  });
}

/** As a window shows it to the account `names` has, which calls people as it says. */
export const shownChat = (seed: ChatSeed, number = 1, names?: RowNames) =>
  presented(fakeChat(seed, number), undefined, false, names);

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
