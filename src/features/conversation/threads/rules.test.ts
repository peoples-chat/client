// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-linux/tests/app/thread_send_test.odin and the rules of whitenoise-linux/app/threads.odin, loaders.odin,
// chatpane.odin and menus.odin
import { describe, expect, it } from "vitest";
import type { ConversationMessage, TimelineMessageRecord } from "../../../backend/backend";
import { BackendError } from "../../../backend/call";
import { canReply } from "../actions/rules";
import {
  inThread,
  isUnavailableParent,
  mainMessages,
  offersThread,
  placementOf,
  placementText,
  threadMessages,
} from "./rules";
import { withThreads } from "../../../backend/fake/threads";

const id = (n: number) => n.toString(16).padStart(64, "0");
const [a, x, y, z, gone] = [id(1), id(2), id(3), id(4), id(5)];

function message(messageIdHex: string, root: string | null = null, parent = root, extra: Partial<TimelineMessageRecord> = {}) {
  const thread = root === null || parent === null ? null : { rootMessageIdHex: root, parentMessageIdHex: parent };
  return {
    timeline: {
      messageIdHex,
      sender: "ab".repeat(32),
      deleted: false,
      kind: thread ? 1111 : 9,
      thread,
      tags: [],
      replyToMessageIdHex: parent,
      replyPreview: parent === null ? null : { messageIdHex: parent },
      // As the core says it: a thread message is answered in its thread.
      actions: { reply: thread === null },
      quotesInThread: false,
      ...extra,
    },
    replies: 0,
    threaded: false,
  } as unknown as ConversationMessage;
}

const ids = (messages: readonly ConversationMessage[]) => messages.map(({ timeline }) => timeline.messageIdHex);

// The window says which messages are in a thread and how many answers each has: the fake as the core does.
describe("the conversation outside a thread", () => {
  it("leaves a thread message to its parent's thread, at any depth", () => {
    const all = withThreads([message(a), message(x, a), message(y, a, x)]);
    expect(ids(mainMessages(all))).toEqual([a]);
  });

  it("shows one whose parent is not loaded where it is, as the reply that it also is", () => {
    const all = withThreads([message(x, gone), message(y, gone, x)]);
    expect(ids(mainMessages(all))).toEqual([x]);
  });
});

describe("a thread", () => {
  it("has the answers to its root, oldest first, without their quote of it", () => {
    const all = [message(a), message(x, a), message(y, a, x), message(z, a)];
    const thread = threadMessages(all, a);
    expect(ids(thread)).toEqual([x, z]);
    expect(thread.every(({ timeline }) => timeline.replyToMessageIdHex === null && timeline.replyPreview === null)).toBe(true);
    // A thread in the thread has its own.
    expect(ids(threadMessages(all, x))).toEqual([y]);
  });

  it("shows a thread message as its root without its quote, and one outside a thread as it is", () => {
    expect(inThread(message(x, a)).timeline.replyPreview).toBeNull();
    const reply = message(y, null, null, { replyToMessageIdHex: a });
    expect(inThread(reply)).toBe(reply);
  });

  it("keeps the quote of what it names in a q tag, as the core says", () => {
    const quoting = message(x, a, a, { quotesInThread: true });
    expect(threadMessages([message(a), quoting], a)[0]?.timeline.replyToMessageIdHex).toBe(a);
  });

  const counts = (all: ConversationMessage[]) => withThreads(all).map(({ replies }) => replies);

  it("counts the answers to each message, without the deleted ones", () => {
    const all = [message(a), message(x, a), message(y, a, x), message(z, a, a, { deleted: true })];
    expect(counts(all)).toEqual([1, 1, 0, 0]);
  });

  // loaders.odin keeps another's deleted row and skips one's own, and counts neither: both leave the loop before
  // `thread_counts[parent] += 1`.
  it("counts no deleted answer, whether another's or one's own", () => {
    const others = message(x, a, a, { deleted: true, deletionSource: "author", sender: "cd".repeat(32) });
    const own = message(y, a, a, { deleted: true, deletionSource: "author" });
    expect(counts([message(a), others])[0]).toBe(0);
    expect(counts([message(a), own])[0]).toBe(0);
    expect(counts([message(a), others, own, message(z, a)])[0]).toBe(1);
  });
});

describe("the actions", () => {
  it("offer Reply only outside a thread: a reply cannot carry the thread's tags", () => {
    const viewer = { ownAccountIdHex: "", canSend: true, canModerate: false };
    expect(canReply(message(x, a).timeline, viewer)).toBe(false);
    expect(canReply(message(a).timeline, viewer)).toBe(true);
  });

  it("offer Reply in thread on every message MDK has, but the open thread's root", () => {
    expect(offersThread(message(a).timeline, null)).toBe(true);
    expect(offersThread(message(x, a).timeline, a)).toBe(true);
    expect(offersThread(message(a).timeline, a)).toBe(false);
    expect(offersThread({ messageIdHex: "outgoing:1" }, null)).toBe(false);
  });
});

describe("whether the open thread can be answered", () => {
  const window = (...messages: ConversationMessage[]) => ({ messages });

  it("is being checked until the conversation is read, and could not be checked when that failed", () => {
    expect(placementOf(null, false, a, false)).toBe("checking");
    expect(placementOf(null, true, a, false)).toBe("error");
  });

  it("is ready with a root that is here, and not with one that is deleted or has no sender", () => {
    expect(placementOf(window(message(a)), false, a, false)).toBe("ready");
    expect(placementOf(window(message(a, null, null, { deleted: true })), false, a, true)).toBe("unavailable");
    expect(placementOf(window(message(a, null, null, { sender: "" })), false, a, true)).toBe("unavailable");
    expect(placementOf(window(), false, a, false)).toBe("unavailable");
  });

  it("stays ready when a root that was seen leaves the window: MDK checks it on sending", () => {
    expect(placementOf(window(message(x)), false, a, true)).toBe("ready");
  });

  it("says why it cannot, in White Noise's words", () => {
    expect(placementText("ready")).toBeNull();
    expect(placementText("checking")).toBe("threads.checking");
    expect(placementText("unavailable")).toBe("threads.unavailable");
    expect(placementText("error")).toBe("threads.check-failed");
  });

  it("knows MDK's refusal of a parent it does not have", () => {
    const refused = (details: string) => new BackendError({ code: "Runtime", details });
    expect(isUnavailableParent(refused("invalid app message payload: thread parent is unavailable"))).toBe(true);
    expect(isUnavailableParent(refused("invalid app message payload: thread root is unavailable"))).toBe(true);
    expect(isUnavailableParent(refused("relay refused"))).toBe(false);
    expect(isUnavailableParent(new BackendError({ code: "InvalidHex", details: "thread parent is unavailable" }))).toBe(false);
  });
});
