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
    const { subId, ids, revision, last, updates, anchored } = await open(signed, "Weekend trip", latest);
    const tail = ids();
    expect(last()).toMatchObject({ hasMoreBefore: true, hasMoreAfter: false });
    const answer = await data(commands.pageConversationWindow(subId, revision(), "older", 50, 0));
    expect(answer).toEqual(revision());
    expect(ids().slice(50)).toEqual(tail);
    expect(updates.at(-1)?.upserts).toHaveLength(50);
    await data(commands.pageConversationWindow(subId, revision(), "older", 200, 0));
    expect(ids()).toHaveLength(200);
    // Full: it stays around its anchor until another row is visible.
    const full = ids();
    await data(commands.pageConversationWindow(subId, revision(), "older", 50, 0));
    expect(ids()).toEqual(full);
    expect(last().hasMoreBefore).toBe(true);
    const oldest = full[0] ?? "";
    await data(commands.setConversationWindowAnchor(subId, revision(), oldest, 0));
    expect(anchored()).toEqual(["retained", oldest]);
    await data(commands.pageConversationWindow(subId, revision(), "older", 50, 0));
    expect(ids().indexOf(oldest)).toBe(50);
    expect(ids()).toHaveLength(200);
    expect(last().hasMoreAfter).toBe(true);
    await data(commands.returnConversationWindowToLatest(subId, revision(), 0));
    expect(anchored()).toEqual(["latest", tail.at(-1)]);
    expect(ids()).toHaveLength(200);
  });

  it("follows new messages at the tail, and stays where the user is elsewhere", async () => {
    const signed = await signedIn();
    const { backend } = signed;
    const { subId, group, ids, revision, last, anchored, updates } = await open(signed, "Weekend trip", latest, 5);
    const first = backend.receiveMessage(group, "new");
    expect(ids().at(-1)).toBe(first);
    expect(updates.at(-1)?.upserts).toHaveLength(1);
    expect(updates.at(-1)?.removed).toHaveLength(1);

    const target = ids()[1] ?? "";
    await data(backend.commands.jumpConversationWindowToMessage(subId, revision(), target, 0));
    expect(anchored()).toEqual(["message", target]);
    const shown = ids();
    backend.receiveMessage(group, "newer");
    expect(ids()).toEqual(shown);
    expect(last().hasMoreAfter).toBe(true);
    // What comes by itself leaves the revision usable.
    const before = revision();
    backend.receiveMessage(group, "newest");
    expect((await backend.commands.returnConversationWindowToLatest(subId, before, 0)).status).toBe("ok");
    expect(last().messages.at(-1)?.timeline.plaintext).toBe("newest");
  });

  it("recovers at the nearest message when the one it is around goes", async () => {
    const signed = await signedIn();
    const { backend } = signed;
    const { subId, group, ids, revision, anchored } = await open(signed, "Book club", latest);
    const [, second = "", third = ""] = ids();
    await data(backend.commands.setConversationWindowAnchor(subId, revision(), second, 0));
    backend.removeMessage(group, second);
    expect(anchored()).toEqual(["recoveredNext", third]);

    const newest = ids().at(-1) ?? "";
    await data(backend.commands.setConversationWindowAnchor(subId, revision(), newest, 0));
    const beforeNewest = ids().at(-2);
    backend.removeMessage(group, newest);
    expect(anchored()).toEqual(["recoveredPrevious", beforeNewest]);
  });

  it("is over when the account is switched", async () => {
    const signed = await signedIn();
    const { backend, scopeId } = signed;
    const { subId, group, revision, states } = await open(signed, "Book club", latest);
    await backend.commands.activateAccountScope(bob.npub);
    const shown = states.length;
    const closed = fail({ code: "ConversationWindowClosed" });
    expect(await backend.commands.returnConversationWindowToLatest(subId, revision(), 0)).toEqual(closed);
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
    ["a message that is not there", at(missing), null, "ConversationWindowMessageNotRetained"],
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

  it("refuse bad commands and stay as they are", async () => {
    const signed = await signedIn();
    const { commands } = signed.backend;
    const { subId, revision, ids, states } = await open(signed, "Book club", latest, 2);
    const shown = states.length;
    const now = revision();
    for (const count of [0, 201]) {
      expect(await commands.pageConversationWindow(subId, now, "older", count, 0)).toEqual(
        fail({ code: "ConversationWindowInvalidLimit" }),
      );
    }
    expect(await commands.setConversationWindowAnchor(subId, now, missing, 0)).toEqual(
      fail({ code: "ConversationWindowAnchorOutside" }),
    );
    expect(await commands.jumpConversationWindowToMessage(subId, now, missing, 0)).toEqual(
      fail({ code: "ConversationWindowMessageNotRetained" }),
    );
    for (const move of [commands.setConversationWindowAnchor, commands.jumpConversationWindowToMessage]) {
      expect(await move(subId, now, " ", 0)).toEqual(fail({ code: "ConversationWindowInvalidTarget" }));
      expect(await move(subId, now, "zz", 0)).toMatchObject({ error: { code: "InvalidHex" } });
      expect(await move(subId, { ...now, generation: "other" }, "zz", 0)).toEqual(
        fail({ code: "ConversationWindowWrongGeneration" }),
      );
    }
    const ahead = { ...now, sequence: String(Number(now.sequence) + 1) };
    const stale = fail({ code: "ConversationWindowStale" });
    expect(await commands.returnConversationWindowToLatest(subId, ahead, 0)).toEqual(stale);
    expect(states).toHaveLength(shown);

    expect((await commands.jumpConversationWindowToMessage(subId, now, ids()[0] ?? "", 0)).status).toBe("ok");
    expect(await commands.returnConversationWindowToLatest(subId, now, 0)).toEqual(stale);
    await commands.closeSubscription(subId);
    expect(await commands.jumpConversationWindowToMessage(subId, revision(), "zz", 0)).toEqual(
      fail({ code: "ConversationWindowClosed" }),
    );
  });

  it("can be made to time out, as any command", async () => {
    const signed = await signedIn();
    const { backend } = signed;
    const { subId, revision } = await open(signed, "Book club", latest);
    backend.fail("returnConversationWindowToLatest", { code: "ConversationWindowTimedOut" });
    expect(await backend.commands.returnConversationWindowToLatest(subId, revision(), 25)).toEqual(
      fail({ code: "ConversationWindowTimedOut" }),
    );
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
    const revision = { generation: "g", sequence: "18446744073709551615" };
    await commands.openConversationWindow("1", "ab", at("cd"), null, 0, "channel");
    await commands.pageConversationWindow("2", revision, "older", 50, 25);
    await commands.setConversationWindowAnchor("2", revision, "cd", 0);
    await commands.returnConversationWindowToLatest("2", revision, 0);
    await commands.jumpConversationWindowToMessage("2", revision, "cd", 0);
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
      ["page_conversation_window", { subId: "2", revision, direction: "older", count: 50, timeoutMs: 25 }],
      ["set_conversation_window_anchor", { subId: "2", revision, messageIdHex: "cd", timeoutMs: 0 }],
      ["return_conversation_window_to_latest", { subId: "2", revision, timeoutMs: 0 }],
      ["jump_conversation_window_to_message", { subId: "2", revision, messageIdHex: "cd", timeoutMs: 0 }],
    ]);
  });

  it("answer with their errors, typed", async () => {
    mockIPC(() => Promise.reject({ code: "ConversationWindowTimedOut" }));
    const { commands } = createTauriBackend();
    expect(await commands.returnConversationWindowToLatest("1", { generation: "g", sequence: "1" }, 0)).toEqual(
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
