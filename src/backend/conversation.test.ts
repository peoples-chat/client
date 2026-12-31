// SPDX-License-Identifier: AGPL-3.0-only
// Conversation windows over the fake, and the differences put together. After the tests of MDK v0.19.0's
// crates/marmot-uniffi/src/commands/conversation_window.rs and
// whitenoise-ios/whitenoise-iosTests/ConversationWindowBindingTests.swift.
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import type {
  Commands,
  ConversationMessage,
  ConversationOpenTarget,
  ConversationWindowUpdate,
  OpenCommandResult,
  OpenError,
  SubscriptionMessage,
} from "./backend";
import { applyConversationUpdate, type ConversationState } from "./conversation";
import { unfilteredQuery } from "./chatListQuery";
import { createFakeBackend, type FakeBackend, fail, fakePeople } from "./fake";
import { createTauriBackend } from "./tauri";

const [alice, bob] = fakePeople;
if (!alice || !bob) throw new Error("the fake knows nobody");

beforeEach(() => void vi.useFakeTimers({ now: 1_800_000_000_000 }));
afterEach(() => {
  clearMocks();
  vi.useRealTimers();
});

const settle = () => vi.advanceTimersByTimeAsync(0);
const latest: ConversationOpenTarget = { type: "latest" };
const automatic: ConversationOpenTarget = { type: "automatic" };
const at = (messageIdHex: string): ConversationOpenTarget => ({ type: "message", messageIdHex });
const missing = "00".repeat(32);

async function data<Data>(answer: Promise<OpenCommandResult<Data>>): Promise<Data> {
  const result = await answer;
  if (result.status === "error") throw new Error(result.error.code);
  return result.data;
}

async function signedIn() {
  const backend = createFakeBackend();
  const { scopeId } = await data(backend.commands.activateAccountScope(alice?.npub ?? ""));
  return { backend, scopeId };
}

async function groupOf(backend: FakeBackend, scopeId: string, title: string): Promise<string> {
  const view = unfilteredQuery("chats");
  const { subId, snapshot } = await data(
    backend.commands.openChatListWindow(scopeId, view, null, backend.channel(() => {})),
  );
  await backend.commands.closeSubscription(subId);
  const row = snapshot.upserts.find(({ row }) => row.title === title);
  if (!row) throw new Error(`no ${title}`);
  return row.row.groupIdHex;
}

/** Opens a window and puts together what comes. */
async function open(
  { backend, scopeId }: { backend: FakeBackend; scopeId: string },
  title: string,
  target: ConversationOpenTarget,
  rows: number | null = null,
) {
  const updates: ConversationWindowUpdate[] = [];
  const states: ConversationState[] = [];
  const show = (update: ConversationWindowUpdate) => {
    updates.push(update);
    states.push(applyConversationUpdate(states.at(-1) ?? null, update));
  };
  const channel = backend.channel<ConversationWindowUpdate>((message: SubscriptionMessage<ConversationWindowUpdate>) => {
    if (message.type !== "update") return;
    show(message.data);
    // As the front end: the next update comes once this one is answered.
    void backend.commands.ackSubscription(message.subId);
  });
  const group = await groupOf(backend, scopeId, title);
  const { subId, snapshot } = await data(
    backend.commands.openConversationWindow(scopeId, group, target, rows, 0, channel),
  );
  show(snapshot);
  await settle();
  const last = () => {
    const state = states.at(-1);
    if (!state) throw new Error("no state");
    return state;
  };
  const ids = () => last().messages.map((message) => message.timeline.messageIdHex);
  const anchored = () => [last().anchor.kind, ids()[last().anchor.index ?? -1]];
  // Once the live state is there, MDK says retained of a message it opened at.
  const opened = [snapshot.anchor.kind, snapshot.order[snapshot.anchor.index ?? -1]];
  return { subId, group, updates, states, last, ids, opened, anchored, revision: () => last().revision };
}

describe("the differences", () => {
  const message = (id: string, plaintext = "") => ({ timeline: { messageIdHex: id, plaintext } }) as ConversationMessage;
  const person = (accountIdHex: string, displayName = "") =>
    ({ accountIdHex, displayName }) as ConversationWindowUpdate["identityUpserts"][number];
  const update = (change: Partial<ConversationWindowUpdate>) =>
    ({
      revision: { generation: "g", sequence: "1" },
      order: [],
      upserts: [],
      removed: [],
      identityUpserts: [],
      identitiesRemoved: [],
      hasMoreAfter: true,
      ...change,
    }) as ConversationWindowUpdate;

  it("are put on the state before them, and keep what did not change", () => {
    const first = applyConversationUpdate(
      null,
      update({
        order: ["a", "b"],
        upserts: [message("a"), message("b")],
        identityUpserts: [person("ana"), person("ben")],
      }),
    );
    const next = applyConversationUpdate(
      first,
      update({
        order: ["b", "c"],
        upserts: [message("b", "edited"), message("c")],
        removed: ["a"],
        identityUpserts: [person("ben", "Ben")],
        identitiesRemoved: ["ana"],
      }),
    );
    expect(next.messages).toEqual([message("b", "edited"), message("c")]);
    expect([...next.identities.values()]).toEqual([person("ben", "Ben")]);
    expect([...first.identities.keys()]).toEqual(["ana", "ben"]);
    const moved = applyConversationUpdate(next, update({ order: ["c", "b"] }));
    expect(moved.messages[0]).toBe(next.messages[1]);
    expect(moved.identities).toBe(next.identities);
    expect(moved).toMatchObject({ revision: { generation: "g", sequence: "1" }, hasMoreAfter: true });
    for (const part of ["order", "upserts", "removed", "identityUpserts"]) expect(moved).not.toHaveProperty(part);
  });
});

describe("a window", () => {
  it("shows the local state first, and then what the account may do", async () => {
    const { states, updates, last } = await open(await signedIn(), "Book club", latest);
    expect(states[0]?.header).toMatchObject({ epoch: null, lifecycle: "recovering", capabilities: { canSend: false } });
    expect(last().header).toMatchObject({ epoch: "1", lifecycle: "stable", capabilities: { canSend: true } });
    expect(updates[1]).toMatchObject({ upserts: [], removed: [], identityUpserts: [], identitiesRemoved: [] });
    expect(last().messages[0]).toBe(states[0]?.messages[0]);
  });

  it("has the bodies of its messages and everybody they refer to", async () => {
    const { last } = await open(await signedIn(), "Book club", latest);
    expect(last().messages[2]?.timeline.body.blocks.map((block) => block.type)).toEqual(["paragraph", "list"]);
    for (const { references } of last().messages) {
      for (const id of [references.sender, references.replyAuthor, ...references.reactions.items.flatMap((r) => r.reactors)]) {
        if (id !== null) expect(last().identities.get(id)?.displayName).toBeTruthy();
      }
    }
    expect(last().messages[4]?.references.reactions).toMatchObject({ totalCount: 2, items: [{ viewerReacted: true }] });
  });

  it("names its people by what the account calls them, as soon as it calls them so", async () => {
    const account = await signedIn();
    const { last } = await open(account, "Book club", latest);
    const sender = last().messages.find(({ timeline }) => timeline.sender !== alice.accountIdHex)?.timeline.sender ?? "";
    const before = last().identities.get(sender)?.displayName;
    expect(last().identities.get(sender)?.nickname).toBeNull();
    // One of this device's own accounts has no nickname: the sender is somebody else's.
    await data(account.backend.commands.removeAccount(sender));
    await account.backend.commands.setNickname(alice.accountIdHex, sender, "Buddy");
    await settle();
    expect(last().identities.get(sender)).toMatchObject({ displayName: "Buddy", nickname: "Buddy" });
    await account.backend.commands.setNickname(alice.accountIdHex, sender, "");
    await settle();
    expect(last().identities.get(sender)).toMatchObject({ displayName: before, nickname: null });
  });

  it("opens at the first unread message, the latest one or the one asked for", async () => {
    const signed = await signedIn();
    const unread = await open(signed, "Book club", automatic);
    const first = unread.last().readState.firstUnreadMessageIdHex;
    expect(unread.opened).toEqual(["firstUnread", first]);
    expect(unread.anchored()).toEqual(["retained", first]);
    expect(unread.last().readState.unreadCount).toBe(3);
    const read = await open(signed, "Weekend trip", automatic);
    expect(read.anchored()).toEqual(["latest", read.ids().at(-1)]);
    expect(read.ids()).toHaveLength(50);
    const id = read.ids()[10] ?? "";
    const chosen = await open(signed, "Weekend trip", at(id.toUpperCase()), 5);
    expect(chosen.opened).toEqual(["message", id]);
    expect(chosen.ids()).toEqual(read.ids().slice(8, 13));
    expect(chosen.last()).toMatchObject({ hasMoreBefore: true, hasMoreAfter: true });
    const empty = await open(signed, "Choir", automatic);
    expect(empty.last()).toMatchObject({
      anchor: { kind: "empty", index: null },
      pendingConfirmation: true,
      header: { capabilities: { participation: "pendingInvitation", canSend: false } },
    });
  });

  it("pages up to 200 messages around the one the user looks at", async () => {
    const signed = await signedIn();
    const { commands } = signed.backend;
    const { subId, ids, last, updates, anchored } = await open(signed, "Weekend trip", latest);
    const tail = ids();
    expect(last()).toMatchObject({ hasMoreBefore: true, hasMoreAfter: false, awaitingPage: false, targetGone: false });
    expect(await data(commands.pageConversationWindow(subId, "older", null))).toBe("added");
    expect(ids().slice(50)).toEqual(tail);
    expect(updates.at(-1)?.upserts).toHaveLength(50);
    await data(commands.pageConversationWindow(subId, "older", null));
    await data(commands.pageConversationWindow(subId, "older", null));
    expect(ids()).toHaveLength(200);
    // Full: it stays around its anchor until another row is visible.
    const full = ids();
    await data(commands.pageConversationWindow(subId, "older", null));
    expect(ids()).toEqual(full);
    expect(last().hasMoreBefore).toBe(true);
    const oldest = full[0] ?? "";
    await data(commands.setConversationWindowAnchor(subId, oldest));
    expect(anchored()).toEqual(["retained", oldest]);
    await data(commands.pageConversationWindow(subId, "older", null));
    expect(ids().indexOf(oldest)).toBe(50);
    expect(ids()).toHaveLength(200);
    expect(last().hasMoreAfter).toBe(true);
    // A page around the message the user sees moves the window to it first.
    const seen = ids()[10] ?? "";
    await data(commands.pageConversationWindow(subId, "older", seen));
    expect(ids().indexOf(seen)).toBeGreaterThan(10);
    await data(commands.returnConversationWindowToLatest(subId));
    expect(anchored()).toEqual(["latest", tail.at(-1)]);
    expect(ids()).toHaveLength(200);
  });

  it("follows new messages at the tail, and stays where the user is elsewhere", async () => {
    const signed = await signedIn();
    const { backend } = signed;
    const { subId, group, ids, last, anchored, updates } = await open(signed, "Weekend trip", latest, 5);
    const first = backend.receiveMessage(group, "new");
    expect(ids().at(-1)).toBe(first);
    expect(updates.at(-1)?.upserts).toHaveLength(1);
    expect(updates.at(-1)?.removed).toHaveLength(1);

    // A message the window has is only anchored on.
    const target = ids()[1] ?? "";
    expect(await data(backend.commands.jumpConversationWindowToMessage(subId, target))).toBe("landed");
    expect(anchored()).toEqual(["retained", target]);
    const shown = ids();
    backend.receiveMessage(group, "newer");
    expect(ids()).toEqual(shown);
    expect(last().hasMoreAfter).toBe(true);
    backend.receiveMessage(group, "newest");
    await data(backend.commands.returnConversationWindowToLatest(subId));
    expect(last().messages.at(-1)?.timeline.plaintext).toBe("newest");
    // One it does not have moves it.
    const older = await open(signed, "Weekend trip", latest, 5);
    expect(await data(backend.commands.jumpConversationWindowToMessage(older.subId, shown[0] ?? ""))).toBe("landed");
    expect(older.anchored()).toEqual(["message", shown[0]]);
  });

  it("recovers at the nearest message when the one it is around goes", async () => {
    const signed = await signedIn();
    const { backend } = signed;
    const { subId, group, ids, anchored } = await open(signed, "Book club", latest);
    const [, second = "", third = ""] = ids();
    await data(backend.commands.setConversationWindowAnchor(subId, second));
    backend.removeMessage(group, second);
    expect(anchored()).toEqual(["recoveredNext", third]);

    const newest = ids().at(-1) ?? "";
    await data(backend.commands.setConversationWindowAnchor(subId, newest));
    const beforeNewest = ids().at(-2);
    backend.removeMessage(group, newest);
    expect(anchored()).toEqual(["recoveredPrevious", beforeNewest]);
  });

  it("is over when the account is switched", async () => {
    const signed = await signedIn();
    const { backend, scopeId } = signed;
    const { subId, group, states } = await open(signed, "Book club", latest);
    await backend.commands.activateAccountScope(bob.npub);
    const shown = states.length;
    const closed = fail({ code: "ConversationWindowClosed" });
    expect(await backend.commands.returnConversationWindowToLatest(subId)).toEqual(closed);
    const refused = await backend.commands.openConversationWindow(scopeId, group, latest, null, 0, backend.channel(() => {}));
    expect(refused).toEqual({ status: "error", error: { code: "scopeClosed" } });
    backend.receiveMessage(group, "for the other account");
    expect(states).toHaveLength(shown);
  });
});

describe("the fake's windows, as MDK's", () => {
  it.each<[string, ConversationOpenTarget, number | null, string]>([
    ["no rows", latest, 0, "ConversationWindowInvalidLimit"],
    ["too many rows", latest, 201, "ConversationWindowInvalidLimit"],
    ["no message", at(" "), null, "ConversationWindowInvalidTarget"],
    ["a malformed message", at("zz"), null, "InvalidHex"],
    ["a short message id", at("abcd"), null, "InvalidHex"],
  ])("do not open with %s", async (_, target, rows, code) => {
    await expect(open(await signedIn(), "Book club", target, rows)).rejects.toThrow(code);
  });

  it("do not open for a chat that is not there, or while the runtime does not run", async () => {
    const { backend, scopeId } = await signedIn();
    const opened = (group: string) =>
      backend.commands.openConversationWindow(scopeId, group, latest, null, 0, backend.channel(() => {}));
    expect(await opened("zz")).toMatchObject({ error: { code: "InvalidHex" } });
    expect(await opened("")).toMatchObject({ error: { code: "InvalidHex" } });
    expect((await opened("abcd")).status).toBe("error");
    const group = await groupOf(backend, scopeId, "Ana");
    backend.setRuntimePhase("suspended");
    expect(await opened(group)).toMatchObject({ error: { code: "runtimeUnavailable" } });
  });

  it("open at the latest messages when the one asked for is gone, and say so", async () => {
    const { last, anchored } = await open(await signedIn(), "Book club", at(missing));
    expect(last().targetGone).toBe(true);
    expect(anchored()[0]).toBe("latest");
  });

  it("refuse bad commands and stay as they are", async () => {
    const signed = await signedIn();
    const { commands } = signed.backend;
    const { subId, states } = await open(signed, "Book club", latest, 2);
    const shown = states.length;
    // It follows the latest already.
    await data(commands.returnConversationWindowToLatest(subId));
    // An anchor the window does not have is nothing; a jump to a message that is gone finds nothing.
    expect(await commands.setConversationWindowAnchor(subId, missing)).toEqual({ status: "ok", data: null });
    expect(await commands.jumpConversationWindowToMessage(subId, missing)).toEqual({ status: "ok", data: "notFound" });
    for (const move of [commands.setConversationWindowAnchor, commands.jumpConversationWindowToMessage]) {
      expect(await move(subId, " ")).toEqual(fail({ code: "ConversationWindowInvalidTarget" }));
      expect(await move(subId, "zz")).toMatchObject({ error: { code: "InvalidHex" } });
    }
    expect(await commands.pageConversationWindow(subId, "older", "zz")).toMatchObject({ error: { code: "InvalidHex" } });
    expect(states).toHaveLength(shown);

    await commands.closeSubscription(subId);
    expect(await commands.jumpConversationWindowToMessage(subId, "zz")).toEqual(fail({ code: "ConversationWindowClosed" }));
  });

  it("can be made to fail, as any command", async () => {
    const signed = await signedIn();
    const { backend } = signed;
    const { subId } = await open(signed, "Book club", latest);
    backend.fail("returnConversationWindowToLatest", { code: "StorageBusy", details: "" });
    expect(await backend.commands.returnConversationWindowToLatest(subId)).toEqual(fail({ code: "StorageBusy", details: "" }));
  });
});

describe("the real commands", () => {
  it("send what Rust expects", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return null;
    });
    const { commands } = createTauriBackend();
    await commands.openConversationWindow("1", "ab", at("cd"), null, 0, "channel");
    await commands.pageConversationWindow("2", "older", "cd");
    await commands.setConversationWindowAnchor("2", "cd");
    await commands.returnConversationWindowToLatest("2");
    await commands.jumpConversationWindowToMessage("2", "cd");
    expect(calls).toEqual([
      [
        "open_conversation_window",
        {
          scopeId: "1",
          groupIdHex: "ab",
          target: { type: "message", messageIdHex: "cd" },
          initialRows: null,
          timeoutMs: 0,
          channel: "channel",
        },
      ],
      ["page_conversation_window", { subId: "2", direction: "older", visibleMessageIdHex: "cd" }],
      ["set_conversation_window_anchor", { subId: "2", messageIdHex: "cd" }],
      ["return_conversation_window_to_latest", { subId: "2" }],
      ["jump_conversation_window_to_message", { subId: "2", messageIdHex: "cd" }],
    ]);
  });

  it("answer with their errors, typed", async () => {
    mockIPC(() => Promise.reject({ code: "ConversationWindowTimedOut" }));
    const { commands } = createTauriBackend();
    expect(await commands.returnConversationWindowToLatest("1")).toEqual(
      fail({ code: "ConversationWindowTimedOut" }),
    );
    expectTypeOf<
      Extract<Awaited<ReturnType<Commands["openConversationWindow"]>>, { status: "error" }>["error"]
    >().toEqualTypeOf<OpenError>();
    // Larger than JavaScript counts.
    expectTypeOf<ConversationWindowUpdate["revision"]["sequence"]>().toEqualTypeOf<string>();
    expectTypeOf<ConversationMessage["timeline"]["sourceEpoch"]>().toEqualTypeOf<string | null>();
    // Who reacted and the raw attachment list are not on the wire.
    expectTypeOf<Extract<keyof ConversationMessage["timeline"], "reactions" | "mediaJson">>().toEqualTypeOf<never>();
  });
});

describe("a window's updates, as core/crates/marmot/src/subscriptions/source.rs sends them (WINDOW_IN_FLIGHT)", () => {
  it("are one at a time: the next waits for the answer, and is the latest", async () => {
    const { backend, scopeId } = await signedIn();
    const group = await groupOf(backend, scopeId, "Book club");
    const updates: ConversationWindowUpdate[] = [];
    const channel = backend.channel<ConversationWindowUpdate>((message: SubscriptionMessage<ConversationWindowUpdate>) => {
      if (message.type === "update") updates.push(message.data);
    });
    const { subId, snapshot } = await data(backend.commands.openConversationWindow(scopeId, group, latest, null, 0, channel));
    await settle();
    // The live state, which nobody answered yet.
    expect(updates).toHaveLength(1);
    const waiting = () => backend.openSubscriptions().find((open) => open.subId === subId);

    const first = backend.receiveMessage(group, "One");
    const second = backend.receiveMessage(group, "Two");
    expect(updates).toHaveLength(1);
    expect(waiting()).toMatchObject({ unanswered: 1, waiting: 1 });

    await backend.commands.ackSubscription(subId);
    expect(updates).toHaveLength(2);
    // Both messages in one update, as the change from what was sent.
    const [, latestUpdate] = updates;
    expect(latestUpdate?.order.slice(-2)).toEqual([first, second]);
    expect(latestUpdate?.upserts.map(({ timeline }) => timeline.messageIdHex)).toEqual([first, second]);
    expect(Number(latestUpdate?.revision.sequence)).toBeGreaterThan(Number(updates[0]?.revision.sequence));
    expect(snapshot.order).not.toContain(first);

    await backend.commands.ackSubscription(subId);
    expect(updates).toHaveLength(2);
    expect(waiting()).toMatchObject({ unanswered: 0, waiting: 0 });
  });
});
