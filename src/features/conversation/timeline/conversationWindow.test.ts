// SPDX-License-Identifier: AGPL-3.0-only
// A conversation's window over the fake: opening it, keeping it open, its commands and how they end.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandError, CommandName } from "../../../backend/backend";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../../backend/fake";
import { seedChats } from "../../../backend/fake/chats";
import { unwrap } from "../../../backend/call";
import { createConversationWindow } from "./conversationWindow";

const self = fakePeople[0]?.accountIdHex ?? "";
const groupOf = (title: string) => seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
const messageOf = (title: string, index: number) => groupOf(title) + (0x1000 + index).toString(16).padStart(32, "0");
const gone = "00".repeat(32);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());
const pass = (milliseconds = 0) => vi.advanceTimersByTimeAsync(milliseconds);

async function open(title: string, { messageIdHex = null as string | null, before = (_: FakeBackend) => {} } = {}) {
  const backend = createFakeBackend();
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
  before(backend);
  const group = groupOf(title);
  const conversation = createConversationWindow({ backend, scopeId, groupIdHex: group, messageIdHex });
  const stop = conversation.start();
  await pass();
  const ids = () => conversation.state().window?.messages.map(({ timeline }) => timeline.messageIdHex) ?? [];
  const called = (name: CommandName) => backend.calls(name).length;
  const subId = () => backend.openSubscriptions()[0]?.subId ?? "";
  return { backend, conversation, group, stop, ids, called, subId, state: conversation.state };
}

const stale: CommandError = { code: "ConversationWindowStale" };
const timedOut: CommandError = { code: "ConversationWindowTimedOut" };
const busy: CommandError = { code: "StorageBusy", details: "" };

describe("opening", () => {
  it("is at the latest message, which it follows", async () => {
    const { state, ids, backend, group } = await open("Weekend trip");
    expect(state()).toMatchObject({ intent: { type: "followingLatest" }, openedAt: { kind: "latest" }, firstUnread: null });
    const id = backend.receiveMessage(group, "new");
    expect(ids().at(-1)).toBe(id);
  });

  it("is at the first unread message, which is remembered as it was then", async () => {
    const { state, backend, group, ids } = await open("Book club");
    const first = ids().at(-3);
    expect(state()).toMatchObject({
      intent: { type: "history", messageIdHex: first },
      openedAt: { kind: "firstUnread", messageIdHex: first },
      firstUnread: first,
    });
    backend.setUnread(group, 1);
    backend.receiveMessage(group, "one more");
    expect(state().window?.readState.unreadCount).toBe(1);
    expect(state().firstUnread).toBe(first);
  });

  it("is at the message asked for", async () => {
    const wanted = messageOf("Weekend trip", 100);
    const { state } = await open("Weekend trip", { messageIdHex: wanted });
    expect(state()).toMatchObject({ openedAt: { kind: "message", messageIdHex: wanted }, intent: { messageIdHex: wanted } });
  });

  it("is at the latest when that one is gone, and says so", async () => {
    const { state, ids } = await open("Weekend trip", { messageIdHex: gone });
    await pass(250);
    expect(state()).toMatchObject({ openingTargetUnavailable: true, error: null, intent: { type: "followingLatest" } });
    expect(ids()).toHaveLength(50);
  });

  it("makes the chat's read state first, once (WorkspaceState+Timeline.swift)", async () => {
    let gate: ReturnType<FakeBackend["hold"]> | undefined;
    const { called, conversation, backend, group, state } = await open("Ana", {
      before: (fake) => void (gate = fake.hold("initializeChatReadState")),
    });
    expect(backend.calls("initializeChatReadState")).toEqual([[expect.any(String), group]]);
    expect(called("openConversationWindow")).toBe(0);
    gate?.release();
    await pass();
    expect(called("openConversationWindow")).toBe(1);
    expect(state().window).not.toBeNull();
    conversation.retry();
    conversation.reopen();
    conversation.start();
    await pass();
    expect(called("initializeChatReadState")).toBe(1);
    expect(called("openConversationWindow")).toBe(4);
  });

  it("opens all the same when the read state could not be made", async () => {
    const { called, state } = await open("Ana", { before: (fake) => fake.fail("initializeChatReadState", busy) });
    expect(called("initializeChatReadState")).toBe(1);
    expect(state().window).not.toBeNull();
    expect(state().error).toBeNull();
  });

  it("opens nothing when it ended while the read state was made", async () => {
    let gate: ReturnType<FakeBackend["hold"]> | undefined;
    const { called, stop } = await open("Ana", { before: (fake) => void (gate = fake.hold("initializeChatReadState")) });
    stop();
    gate?.release();
    await pass();
    expect(called("openConversationWindow")).toBe(0);
  });

  it("is tried again, and at once when the reader asks", async () => {
    const { state, conversation, called } = await open("Ana", { before: (fake) => fake.fail("openConversationWindow", busy, 2) });
    expect(state()).toMatchObject({ window: null, error: busy });
    conversation.retry();
    expect(state().error).toBeNull();
    await pass();
    expect(called("openConversationWindow")).toBe(2);
    expect(state().error).toEqual(busy);
    await pass(250);
    expect(state()).toMatchObject({ error: null });
    expect(state().window?.messages).toHaveLength(6);
  });

  it("ends with the scope and with the screen", async () => {
    const { backend, stop } = await open("Ana");
    expect(backend.openSubscriptions()).toHaveLength(1);
    stop();
    await pass();
    expect(backend.openSubscriptions()).toHaveLength(0);
    const other = await open("Ana");
    await other.backend.commands.deactivateAccountScope();
    await pass(10_000);
    expect(other.called("openConversationWindow")).toBe(1);
  });
});

describe("a window that ends", () => {
  it("is opened again at the latest message, and keeps what is shown meanwhile", async () => {
    const { backend, state, subId, ids } = await open("Weekend trip");
    const shown = ids();
    backend.endSubscription(subId());
    expect(ids()).toEqual(shown);
    await pass(250);
    expect(backend.calls("openConversationWindow").at(-1)?.[2]).toEqual({ type: "latest" });
    expect(state().error).toBeNull();
  });

  it("is opened again at the message the reader looks at, or at the latest when that is gone", async () => {
    const { backend, conversation, subId, ids, state, group } = await open("Weekend trip");
    const place = ids()[10] ?? "";
    conversation.setVisibleAnchor(place);
    await pass();
    backend.endSubscription(subId());
    await pass(250);
    expect(backend.calls("openConversationWindow").at(-1)?.[2]).toEqual({ type: "message", messageIdHex: place });
    backend.endSubscription(subId());
    backend.removeMessage(group, place);
    await pass(1000);
    expect(backend.calls("openConversationWindow").at(-1)?.[2]).toEqual({ type: "latest" });
    expect(state()).toMatchObject({ intent: { type: "followingLatest" }, error: null });
  });

  it("is open and goes on after a read that failed", async () => {
    const { backend, state, subId, group, ids } = await open("Ana");
    backend.failSubscription(subId(), busy);
    expect(state().error).toEqual(busy);
    const id = backend.receiveMessage(group, "on");
    expect(ids().at(-1)).toBe(id);
    expect(state().error).toBeNull();
  });
});

describe("messages that left without the window being told", () => {
  it("leave when it is opened again at the latest messages, which stay shown until the new window comes", async () => {
    const { backend, conversation, ids, state, group, called } = await open("Weekend trip");
    const [first, last] = [ids()[0] ?? "", ids().at(-1) ?? ""];
    backend.expireMessages(group, [first, last]);
    await pass();
    // MDK does not tell the window.
    expect(ids()).toContain(last);
    const gate = backend.hold("openConversationWindow");
    conversation.reopen();
    await pass();
    expect(ids()).toContain(last);
    gate.release();
    await pass();
    expect(ids()).not.toContain(first);
    expect(ids()).not.toContain(last);
    expect(called("openConversationWindow")).toBe(2);
    expect(backend.calls("openConversationWindow").at(-1)?.[2]).toEqual({ type: "latest" });
    expect(state()).toMatchObject({ intent: { type: "followingLatest" }, error: null, openedAt: { kind: "latest" } });
    expect(backend.openSubscriptions()).toHaveLength(1);
  });

  it("leave around the message the reader looks at, which stays where it is", async () => {
    const { backend, conversation, ids, state, group } = await open("Weekend trip");
    const place = ids()[10] ?? "";
    const expired = ids()[9] ?? "";
    conversation.setVisibleAnchor(place);
    await pass();
    backend.expireMessages(group, [expired]);
    conversation.reopen();
    await pass();
    expect(backend.calls("openConversationWindow").at(-1)?.[2]).toEqual({ type: "message", messageIdHex: place });
    expect(ids()).toContain(place);
    expect(ids()).not.toContain(expired);
    expect(state().intent).toEqual({ type: "history", messageIdHex: place });
  });

  it("take the reader to the latest when the message they looked at expired, without calling it unavailable", async () => {
    const { backend, conversation, ids, state, group } = await open("Weekend trip");
    const place = ids()[10] ?? "";
    conversation.setVisibleAnchor(place);
    await pass();
    backend.expireMessages(group, [place]);
    conversation.reopen();
    await pass(250);
    expect(backend.calls("openConversationWindow").at(-1)?.[2]).toEqual({ type: "latest" });
    expect(ids()).not.toContain(place);
    expect(state()).toMatchObject({ intent: { type: "followingLatest" }, openingTargetUnavailable: false, error: null });
  });

  it("open nothing once the window ended", async () => {
    const { conversation, stop, called } = await open("Ana");
    stop();
    conversation.reopen();
    await pass(1000);
    expect(called("openConversationWindow")).toBe(1);
  });
});

describe("pages", () => {
  it("are of 50, one at a time, as long as there are more", async () => {
    const { conversation, backend, state, ids, called } = await open("Weekend trip");
    const gate = backend.hold("pageConversationWindow");
    const first = conversation.loadOlder();
    void conversation.loadOlder();
    await pass();
    expect(state().loadingOlder).toBe(true);
    expect(called("pageConversationWindow")).toBe(1);
    gate.release();
    await first;
    expect(state().loadingOlder).toBe(false);
    expect(ids()).toHaveLength(100);
    expect(backend.calls("pageConversationWindow")[0]?.slice(2)).toEqual(["older", 50, 0]);
    await conversation.loadNewer();
    expect(called("pageConversationWindow")).toBe(1);
    const short = await open("Ana");
    await short.conversation.loadOlder();
    expect(short.called("pageConversationWindow")).toBe(0);
  });

  it("are loading until their messages are there", async () => {
    const { conversation, backend, state } = await open("Weekend trip");
    // The answer comes before what it names.
    backend.commands.pageConversationWindow = async () => {
      const revision = state().window?.revision;
      return { status: "ok", data: { generation: revision?.generation ?? "", sequence: String(Number(revision?.sequence) + 1) } };
    };
    const page = conversation.loadOlder();
    await pass(1000);
    expect(state().loadingOlder).toBe(true);
    backend.receiveMessage(groupOf("Weekend trip"), "the update");
    await page;
    expect(state().loadingOlder).toBe(false);
  });

  it("wait for an update after a timeout", async () => {
    const { conversation, backend, state, called, group } = await open("Weekend trip");
    backend.fail("pageConversationWindow", timedOut);
    await conversation.loadOlder();
    expect(state()).toMatchObject({ awaitingPage: true, error: timedOut });
    await conversation.loadOlder();
    expect(called("pageConversationWindow")).toBe(1);
    backend.receiveMessage(group, "it goes on");
    expect(state()).toMatchObject({ awaitingPage: false, error: null });
    await conversation.loadOlder();
    expect(called("pageConversationWindow")).toBe(2);
  });

  it("are asked for again when another update overtook them, without an error", async () => {
    const { conversation, backend, state, called } = await open("Weekend trip");
    backend.fail("pageConversationWindow", stale, 3);
    const page = conversation.loadOlder();
    await pass(1500);
    await page;
    expect(called("pageConversationWindow")).toBe(3);
    expect(state()).toMatchObject({ pagingRetry: 1, error: null });
  });

  it("that were refused say why until one comes", async () => {
    const { conversation, backend, state, group } = await open("Weekend trip");
    backend.fail("pageConversationWindow", busy);
    await conversation.loadOlder();
    expect(state()).toMatchObject({ error: busy, pagingRetry: 0 });
    backend.receiveMessage(group, "an update");
    expect(state().error).toEqual(busy);
    await conversation.loadOlder();
    expect(state().error).toBeNull();
  });
});

describe("where the reader is", () => {
  it("is told to the window once", async () => {
    const { conversation, ids, called, state } = await open("Weekend trip");
    const place = ids()[20] ?? "";
    conversation.reportViewport(false, place);
    conversation.reportViewport(false, place);
    await pass();
    expect(called("setConversationWindowAnchor")).toBe(1);
    expect(state()).toMatchObject({ intent: { type: "history", messageIdHex: place }, window: { anchor: { kind: "retained" } } });
    conversation.setVisibleAnchor(gone);
    await pass();
    expect(called("setConversationWindowAnchor")).toBe(1);
  });

  it("is told only with the last of several places", async () => {
    const { conversation, backend, ids, called } = await open("Weekend trip");
    const gate = backend.hold("setConversationWindowAnchor");
    for (const index of [20, 21, 22]) {
      conversation.setVisibleAnchor(ids()[index] ?? "");
      await pass();
    }
    gate.release();
    await pass();
    expect(called("setConversationWindowAnchor")).toBe(2);
    expect(backend.calls("setConversationWindowAnchor").at(-1)?.[2]).toBe(ids()[22]);
  });

  it("follows again at the end, once", async () => {
    const { conversation, ids, called, state } = await open("Weekend trip");
    conversation.reportViewport(true, null);
    expect(called("returnConversationWindowToLatest")).toBe(0);
    conversation.setVisibleAnchor(ids()[20] ?? "");
    await pass();
    conversation.reportViewport(true, null);
    conversation.reportViewport(true, null);
    await pass();
    expect(called("returnConversationWindowToLatest")).toBe(1);
    expect(state()).toMatchObject({ intent: { type: "followingLatest" }, window: { anchor: { kind: "latest" } } });
    expect(conversation.isFollowingLatest()).toBe(true);
  });

  it("is not the end while newer messages are not loaded", async () => {
    const { conversation, called } = await open("Weekend trip", { messageIdHex: messageOf("Weekend trip", 100) });
    conversation.reportViewport(true, null);
    await pass();
    expect(called("returnConversationWindowToLatest")).toBe(0);
  });

  it("is moved to the latest with an error that stays until the next move", async () => {
    const { conversation, backend, state, ids, group } = await open("Weekend trip");
    conversation.setVisibleAnchor(ids()[20] ?? "");
    await pass();
    backend.fail("returnConversationWindowToLatest", busy);
    await conversation.followLatest();
    expect(state().error).toEqual(busy);
    expect(conversation.isFollowingLatest()).toBe(false);
    backend.receiveMessage(group, "an update");
    expect(state().error).toEqual(busy);
    await conversation.followLatest();
    expect(state().error).toBeNull();
    expect(conversation.isFollowingLatest()).toBe(true);
  });
});

describe("a jump", () => {
  it("lands when the message is there", async () => {
    const { conversation, ids, state } = await open("Weekend trip");
    const wanted = messageOf("Weekend trip", 30);
    expect(await conversation.jumpTo(wanted)).toEqual({ type: "landed" });
    expect(ids()).toContain(wanted);
    expect(state()).toMatchObject({ intent: { type: "history", messageIdHex: wanted }, error: null });
  });

  it("finds nothing when it is gone, and the window stays", async () => {
    const { conversation, ids, state } = await open("Weekend trip");
    const shown = ids();
    expect(await conversation.jumpTo(gone)).toEqual({ type: "notFound" });
    expect(ids()).toEqual(shown);
    expect(state().error).toBeNull();
  });

  it("fails for another reason", async () => {
    const { conversation, backend } = await open("Weekend trip");
    backend.fail("jumpConversationWindowToMessage", busy);
    expect(await conversation.jumpTo(messageOf("Weekend trip", 30))).toMatchObject({ type: "failed" });
    backend.refuse("jumpConversationWindowToMessage");
    expect(await conversation.jumpTo(messageOf("Weekend trip", 30))).toMatchObject({ type: "failed" });
  });

  it("is superseded by the next move, and by the end of the window", async () => {
    const { conversation, backend, called, subId } = await open("Weekend trip");
    const gate = backend.hold("jumpConversationWindowToMessage");
    const first = conversation.jumpTo(messageOf("Weekend trip", 30));
    await pass();
    const second = conversation.jumpTo(messageOf("Weekend trip", 60));
    await pass();
    gate.release();
    expect(await first).toEqual({ type: "superseded" });
    expect(await second).toEqual({ type: "landed" });
    expect(called("jumpConversationWindowToMessage")).toBe(2);

    const again = backend.hold("jumpConversationWindowToMessage");
    const third = conversation.jumpTo(messageOf("Weekend trip", 90));
    await pass();
    backend.endSubscription(subId());
    await pass(250);
    again.release();
    expect(await third).toEqual({ type: "superseded" });
  });

  it("retires a page that waits behind it", async () => {
    const { conversation, backend, called } = await open("Weekend trip");
    const gate = backend.hold("setConversationWindowAnchor");
    conversation.setVisibleAnchor(messageOf("Weekend trip", 230));
    const page = conversation.loadOlder();
    const jump = conversation.jumpTo(messageOf("Weekend trip", 30));
    await pass();
    gate.release();
    await page;
    expect(await jump).toEqual({ type: "landed" });
    expect(called("pageConversationWindow")).toBe(0);
  });
});
