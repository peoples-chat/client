// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationReadMarker.swift (its rules)
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ConversationMessage } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import type { ConversationState } from "../../../backend/conversation";
import { createFakeBackend, fakePeople } from "../../../backend/fake";
import { seedChats } from "../../../backend/fake/chats";
import { createConversationWindow } from "../timeline/conversationWindow";
import { canBeMarked, coalescingDelay, createReadMarker, maxFailedAttempts } from "./readMarker";

const self = fakePeople[0]?.accountIdHex ?? "";
const pass = (milliseconds = 0) => vi.advanceTimersByTimeAsync(milliseconds);

beforeEach(() => void vi.useFakeTimers({ now: new Date("2026-03-02T09:30:00Z") }));
afterEach(() => void vi.useRealTimers());

async function open(title = "Weekend trip") {
  const backend = createFakeBackend();
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
  const groupIdHex = seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
  const conversation = createConversationWindow({ backend, scopeId, groupIdHex });
  conversation.start();
  await pass();
  const marker = createReadMarker({ backend, scopeId, groupIdHex });
  const window = () => conversation.state().window as ConversationState;
  marker.update(window());
  conversation.subscribe(() => marker.update(window()));
  const ids = () => window().messages.map(({ timeline }) => timeline.messageIdHex);
  const marked = () => backend.calls("markTimelineMessageRead").map((call) => ids().indexOf(call[2]));
  /** The messages from one place to another, not itself, are on the screen. */
  const see = (from: number, to: number) => marker.setVisible(ids().slice(from, to));
  return { backend, marker, window, ids, marked, see, groupIdHex };
}

test("marks the newest message seen, once for a burst", async () => {
  const { marked, see } = await open();
  see(0, 5);
  see(3, 9);
  see(1, 6);
  await pass(coalescingDelay - 1);
  expect(marked()).toEqual([]);
  await pass(1);
  expect(marked()).toEqual([8]);
});

test("never moves back, also behind what another device read", async () => {
  const { marked, see, marker, window, ids } = await open();
  see(10, 15);
  await pass(coalescingDelay);
  see(0, 5);
  await pass(coalescingDelay);
  expect(marked()).toEqual([14]);
  marker.update({ ...window(), readState: { ...window().readState, lastReadMessageIdHex: ids()[20] ?? "" } });
  see(16, 18);
  await pass(coalescingDelay);
  expect(marked()).toEqual([14]);
  see(19, 23);
  await pass(coalescingDelay);
  expect(marked()).toEqual([14, 22]);
});

test("marks nothing that may be before what was read outside the window", async () => {
  const { marked, see, marker, window, ids } = await open();
  const readState = { ...window().readState, lastReadMessageIdHex: "ff".repeat(32), unreadCount: 0, firstUnreadMessageIdHex: null };
  marker.update({ ...window(), readState });
  see(0, 5);
  await pass(coalescingDelay);
  expect(marked()).toEqual([]);
  // The first unread one says where it was.
  marker.update({ ...window(), readState: { ...readState, unreadCount: 3, firstUnreadMessageIdHex: ids()[10] ?? "" } });
  see(0, 5);
  await pass(coalescingDelay);
  expect(marked()).toEqual([]);
  see(8, 12);
  await pass(coalescingDelay);
  expect(marked()).toEqual([11]);
});

test("at the end, all that is loaded is unread when the first unread one is before it", async () => {
  const { marked, see, marker, window } = await open();
  const readState = { ...window().readState, lastReadMessageIdHex: "ff".repeat(32), unreadCount: 90, firstUnreadMessageIdHex: "fe".repeat(32) };
  marker.update({ ...window(), readState, hasMoreAfter: true });
  see(0, 5);
  await pass(coalescingDelay);
  expect(marked()).toEqual([]);
  marker.update({ ...window(), readState, hasMoreAfter: false });
  see(0, 5);
  await pass(coalescingDelay);
  expect(marked()).toEqual([4]);
});

test("tries five times, and then waits for something newer", async () => {
  const { backend, marked, see } = await open();
  backend.fail("markTimelineMessageRead", { code: "AccountWorkerBusy" }, 20);
  see(0, 5);
  await pass(coalescingDelay * 20);
  expect(marked()).toEqual(Array(maxFailedAttempts).fill(4));
  see(0, 6);
  await pass(coalescingDelay);
  expect(marked()).toHaveLength(maxFailedAttempts + 1);
});

test("waits for the runtime without asking", async () => {
  const { backend, marker, marked, see } = await open();
  // A gate, so that the windows stay: only the command finds no runtime.
  const mark = backend.commands.markTimelineMessageRead;
  let calls = 0;
  backend.commands.markTimelineMessageRead = async (...args) => {
    calls += 1;
    return calls === 1 ? { status: "error", error: { code: "runtimeUnavailable" } } : mark(...args);
  };
  see(0, 5);
  await pass(coalescingDelay * 20);
  expect(calls).toBe(1);
  marker.resume();
  await pass(coalescingDelay);
  expect(marked()).toEqual([4]);
});

test("waits while nobody sees the screen", async () => {
  const { marker, marked, see } = await open();
  marker.setActive(false);
  see(0, 5);
  await pass(coalescingDelay);
  expect(marked()).toEqual([]);
  marker.setActive(true);
  await pass(coalescingDelay);
  expect(marked()).toEqual([4]);
});

test("marks what was seen when the screen goes", async () => {
  const { marker, marked, see } = await open();
  see(0, 5);
  marker.stop();
  await pass();
  expect(marked()).toEqual([4]);
  see(0, 9);
  await pass(coalescingDelay);
  expect(marked()).toEqual([4]);
});

test("marks an own message once it is delivered, though nothing on the screen moved", async () => {
  const { backend, marker, marked, window, ids } = await open();
  const last = window().messages.length - 1;
  const own = window().messages[last] as ConversationMessage;
  const waiting = { ...own, timeline: { ...own.timeline, direction: "sent", sourceMessageIdHex: null, sourceEpoch: null } };
  marker.update({ ...window(), messages: [...window().messages.slice(0, -1), waiting] });
  marker.setVisible(ids().slice(-1));
  await pass(coalescingDelay);
  expect(marked()).toEqual([]);
  marker.update({ ...window(), messages: [...window().messages.slice(0, -1), own] });
  await pass(coalescingDelay);
  expect(marked()).toEqual([last]);
  expect(backend.calls("markTimelineMessageRead")).toHaveLength(1);
});

test("what counts as read", async () => {
  const { window } = await open();
  const message = window().messages[0] as ConversationMessage;
  const like = (change: Partial<ConversationMessage["timeline"]>) => canBeMarked({ ...message, timeline: { ...message.timeline, ...change } });
  expect(like({})).toBe(true);
  expect(like({ content: { type: "location", latitude: "1.000000", longitude: "2.000000" } })).toBe(true);
  expect(like({ content: { type: "poll" } })).toBe(true);
  expect(like({ content: { type: "system" } })).toBe(true);
  expect(like({ content: { type: "agentActivity", text: "", status: { state: "done" } } })).toBe(false);
  expect(like({ content: { type: "hidden" } })).toBe(false);
  expect(like({ deleted: true })).toBe(false);
  expect(like({ sourceMessageIdHex: null, sourceEpoch: null })).toBe(false);
});
