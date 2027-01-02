// SPDX-License-Identifier: AGPL-3.0-only
// The chat list's commands and windows over the fake, and the differences put together. After
// whitenoise-mac/whitenoise-macTests/ChatListTests.swift.
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import type { ChatListViewQuery, ChatListWindowUpdate, Commands, OpenError, PresentedChatRow } from "./backend";
import { applyChatListUpdate, type ChatListState, followChatList } from "./chatList";
import { unfilteredQuery } from "./chatListQuery";
import { createFakeBackend, type FakeBackend, fail, fakePeople, ok } from "./fake";
import { createTauriBackend } from "./tauri";

const [alice, bob] = fakePeople;
if (!alice || !bob) throw new Error("the fake knows nobody");

beforeEach(() => void vi.useFakeTimers({ now: 1_800_000_000_000 }));
afterEach(() => {
  clearMocks();
  vi.useRealTimers();
});

const settle = () => vi.advanceTimersByTimeAsync(0);
const chats = unfilteredQuery("chats");

const aliceRef = alice.npub;

async function signedIn() {
  const backend = createFakeBackend();
  const scope = await backend.commands.activateAccountScope(aliceRef);
  if (scope.status !== "ok") throw new Error("no scope");
  return { backend, scopeId: scope.data.scopeId };
}

async function data<Data>(answer: Promise<{ status: "ok"; data: Data } | { status: "error"; error: OpenError }>) {
  const result = await answer;
  if (result.status === "error") throw new Error(result.error.code);
  return result.data;
}

/** Follows a window and keeps its states and errors. */
async function follow(backend: FakeBackend, scopeId: string, query = chats, rows: number | null = null) {
  const states: ChatListState[] = [];
  const errors: string[] = [];
  let closed = false;
  const window = followChatList(
    backend,
    scopeId,
    query,
    {
      onChange: (state) => states.push(state),
      onError: (error) => errors.push(error instanceof Error ? "thrown" : (error as OpenError).code),
      onScopeClosed: () => {
        closed = true;
      },
    },
    rows,
  );
  await settle();
  const last = () => {
    const state = states.at(-1);
    if (!state) throw new Error("no state");
    return state;
  };
  return { window, states, errors, last, closed: () => closed, titles: () => titles(last().rows) };
}

const titles = (rows: PresentedChatRow[]) => rows.map((row) => row.row.title);
const all = ["Weekend trip", "Ana", "Book club", "Ben", "Neighbours", "Choir"];

async function idOf(backend: FakeBackend, scopeId: string, title: string): Promise<string> {
  for (const view of ["chats", "archived", "left"] as const) {
    const opened = await data(
      backend.commands.openChatListWindow(scopeId, unfilteredQuery(view), null, backend.channel(() => {})),
    );
    await backend.commands.closeSubscription(opened.subId);
    const row = opened.snapshot.upserts.find(({ row }) => row.title === title);
    if (row) return row.row.groupIdHex;
  }
  throw new Error(`no ${title}`);
}

describe("the differences", () => {
  const row = (id: string, unreadCount = 0) => ({ row: { groupIdHex: id, unreadCount } }) as PresentedChatRow;
  const update = (order: string[], upserts: PresentedChatRow[], removed: string[] = []): ChatListWindowUpdate => ({
    subscriptionGeneration: "g",
    sequence: "1",
    view: "chats",
    order,
    upserts,
    removed,
    hasMoreBefore: false,
    hasMoreAfter: true,
    anchor: { type: "top" },
  });

  it("are put on the state before them, and keep the rows that did not change", () => {
    const first = applyChatListUpdate(null, update(["a", "b"], [row("a"), row("b")]));
    const next = applyChatListUpdate(first, update(["c", "b"], [row("b", 1), row("c")], ["a"]));
    expect(next.rows).toEqual([row("c"), row("b", 1)]);
    const moved = applyChatListUpdate(next, update(["b", "c"], []));
    expect(moved.rows[0]).toBe(next.rows[1]);
    expect(moved).toMatchObject({ sequence: "1", hasMoreAfter: true, anchor: { type: "top" } });
    expect(moved).not.toHaveProperty("order");
  });
});

describe("a window", () => {
  it("shows the view's chats, pinned ones first", async () => {
    const { backend, scopeId } = await signedIn();
    const { titles, last } = await follow(backend, scopeId);
    expect(titles()).toEqual(all);
    expect(last()).toMatchObject({ view: "chats", hasMoreBefore: false, hasMoreAfter: false });
    for (const [view, expected] of [
      ["unread", ["Ana", "Book club"]],
      ["archived", ["Old flat"]],
      ["left", ["Running group"]],
    ] as const) {
      expect((await follow(backend, scopeId, unfilteredQuery(view))).titles()).toEqual(expected);
    }
  });

  it("shows what changed, and answers each update", async () => {
    const { backend, scopeId } = await signedIn();
    const { titles, states, last } = await follow(backend, scopeId);
    const before = last();
    await backend.commands.setGroupArchived(scopeId, await idOf(backend, scopeId, "Ana"), true);
    await settle();
    expect(titles()).toEqual(all.filter((title) => title !== "Ana"));
    expect(last().rows[0]).toBe(before.rows[0]);
    expect(states).toHaveLength(2);
    expect(backend.openSubscriptions().map(({ unanswered }) => unanswered)).toEqual([0]);
  });

  it("adds a page at a time, once, and only while there is more", async () => {
    const { backend, scopeId } = await signedIn();
    const { window, titles, last } = await follow(backend, scopeId, chats, 2);
    expect(titles()).toEqual(all.slice(0, 2));
    expect(last().hasMoreAfter).toBe(true);
    await Promise.all([window.page("forward"), window.page("forward"), window.page("backward")]);
    expect(titles()).toEqual(all);
    await window.page("forward");
    expect(backend.calls("pageChatListWindow").map(([, sequence, direction, count]) => [sequence, direction, count])).toEqual([
      ["0", "forward", 50],
    ]);
  });

  it("runs commands one after the other, each on what the one before it showed", async () => {
    const { backend, scopeId } = await signedIn();
    const { window, last, errors } = await follow(backend, scopeId, chats, 3);
    const second = last().rows[1]?.row.groupIdHex ?? "";
    const gate = backend.hold("setChatListWindowAnchor");
    const done = Promise.all([window.setVisibleAnchor(second), window.page("forward"), window.returnToTop()]);
    await gate.reached;
    expect(backend.calls("pageChatListWindow")).toEqual([]);
    gate.release();
    await done;
    expect(backend.calls("setChatListWindowAnchor")[0]?.[1]).toBe("0");
    expect(backend.calls("pageChatListWindow")[0]?.[1]).toBe("1");
    expect(backend.calls("returnChatListWindowToTop")[0]?.[1]).toBe("2");
    expect(last().anchor).toEqual({ type: "top" });
    expect(errors).toEqual([]);
  });

  it("waits until a command's rows are there, also when its answer is first", async () => {
    const { backend, scopeId } = await signedIn();
    let subId = "";
    const open = backend.commands.openChatListWindow;
    backend.commands.openChatListWindow = async (...args) => {
      const opened = await open(...args);
      if (opened.status === "ok") subId = opened.data.subId;
      return opened;
    };
    const { window, last } = await follow(backend, scopeId, chats, 2);
    backend.commands.pageChatListWindow = async () => ({ status: "ok", data: "7" });
    let settled = false;
    const page = window.page("forward").then(() => {
      settled = true;
    });
    await settle();
    expect(settled).toBe(false);
    const { rows, ...rest } = last();
    const order = rows.map((row) => row.row.groupIdHex);
    backend.sendUpdate<ChatListWindowUpdate>(subId, { ...rest, sequence: "7", order, upserts: [], removed: [] });
    await page;
    expect(last().sequence).toBe("7");
  });

  it("keeps the row the user looks at, or the nearest one that stayed", async () => {
    const { backend, scopeId } = await signedIn();
    const { window, last } = await follow(backend, scopeId);
    const ids = last().rows.map((row) => row.row.groupIdHex);
    const [, second = "", third = ""] = ids;
    await window.setVisibleAnchor(second);
    expect(last().anchor).toEqual({ type: "retained", groupIdHex: second, index: 1 });
    await window.setVisibleAnchor(second);
    await window.setVisibleAnchor("abcd");
    expect(backend.calls("setChatListWindowAnchor")).toHaveLength(1);
    await backend.commands.setGroupArchived(scopeId, second, true);
    await settle();
    expect(last().anchor).toEqual({ type: "recovered", groupIdHex: third, index: 1 });
  });

  it("is silent about a sequence that moved on and a row that left", async () => {
    const { backend, scopeId } = await signedIn();
    const { window, last, errors } = await follow(backend, scopeId);
    const id = last().rows[1]?.row.groupIdHex ?? "";
    for (const code of ["ChatWindowStale", "ChatWindowAnchorOutside", "ChatWindowClosed"] as const) {
      backend.fail("setChatListWindowAnchor", { code });
      await window.setVisibleAnchor(id);
    }
    expect(errors).toEqual([]);
    backend.fail("setChatListWindowAnchor", { code: "StorageBusy", details: "" });
    await window.setVisibleAnchor(id);
    backend.refuse("returnChatListWindowToTop");
    await window.returnToTop();
    expect(errors).toEqual(["StorageBusy", "thrown"]);
    await window.setVisibleAnchor(id);
    expect(last().anchor.type).toBe("retained");
  });

  it("opens again when it ends, and drops what was asked of the old one", async () => {
    const { backend, scopeId } = await signedIn();
    const { window, states, titles, errors } = await follow(backend, scopeId, chats, 2);
    const gate = backend.hold("pageChatListWindow");
    const page = window.page("forward");
    await gate.reached;
    const [open] = backend.openSubscriptions();
    backend.endSubscription(open?.subId ?? "", { code: "StorageBusy", details: "" });
    await vi.advanceTimersByTimeAsync(250);
    gate.release();
    await page;
    expect(errors).toEqual(["StorageBusy"]);
    expect(titles()).toEqual(all.slice(0, 2));
    expect(new Set(states.map((state) => state.subscriptionGeneration)).size).toBe(2);
  });

  it("is over when the account is switched, and when it is stopped", async () => {
    const { backend, scopeId } = await signedIn();
    const first = await follow(backend, scopeId);
    await backend.commands.activateAccountScope(bob.npub);
    expect(backend.openSubscriptions()).toEqual([]);
    await first.window.returnToTop();
    expect(first.errors).toEqual([]);
    expect((await follow(backend, scopeId)).closed()).toBe(true);

    const { backend: other, scopeId: otherScope } = await signedIn();
    const second = await follow(other, otherScope);
    second.window.stop();
    await settle();
    expect(other.openSubscriptions()).toEqual([]);
    await second.window.returnToTop();
    expect(other.calls("returnChatListWindowToTop")).toEqual([]);
    expect(second.states).toHaveLength(1);
  });
});

describe("the fake's windows, as MDK's", () => {
  const open = async (query: ChatListViewQuery, rows: number | null = null) => {
    const { backend, scopeId } = await signedIn();
    return backend.commands.openChatListWindow(scopeId, query, rows, backend.channel(() => {}));
  };

  it.each([0, 101])("refuse %i rows", async (rows) => {
    expect(await open(chats, rows)).toEqual(fail({ code: "ChatWindowInvalidLimit" }));
  });

  it("refuse a search in messages, which the ids take", async () => {
    const query: ChatListViewQuery = {
      view: "chats",
      filter: [{ type: "any", children: [1, 2] }, { type: "text", text: "friday" }, { type: "messageText", text: "friday" }],
    };
    expect(await open(query)).toEqual(fail({ code: "InvalidChatListQuery", reason: "messageTextInWindow" }));
    const { backend, scopeId } = await signedIn();
    const ids = await data(backend.commands.chatListIds(scopeId, query));
    expect(ids).toEqual([await idOf(backend, scopeId, "Book club")]);
  });

  it("refuse stale and unknown sequences, bad pages and rows outside", async () => {
    const { backend, scopeId } = await signedIn();
    const { commands } = backend;
    const { subId } = await data(commands.openChatListWindow(scopeId, chats, 1, backend.channel(() => {})));
    expect(await commands.pageChatListWindow(subId, "0", "forward", 101)).toEqual(fail({ code: "ChatWindowInvalidLimit" }));
    expect(await commands.pageChatListWindow(subId, "0", "forward", 1)).toEqual({ status: "ok", data: "1" });
    for (const sequence of ["0", "2"]) {
      expect(await commands.returnChatListWindowToTop(subId, sequence)).toEqual(fail({ code: "ChatWindowStale" }));
    }
    expect(await commands.setChatListWindowAnchor(subId, "1", "abcd")).toEqual(fail({ code: "ChatWindowAnchorOutside" }));
    expect(await commands.setChatListWindowAnchor(subId, "1", "zz")).toMatchObject({ error: { code: "InvalidHex" } });
    await commands.closeSubscription(subId);
    expect(await commands.returnChatListWindowToTop(subId, "1")).toEqual(fail({ code: "ChatWindowClosed" }));
  });

  it.each([
    ["sharedChild", [{ type: "all", children: [1, 1] }, { type: "condition", condition: "pinned" }]],
    ["childOutOfRange", [{ type: "not", child: 5 }]],
    ["childNotAfterParent", [{ type: "not", child: 0 }]],
    ["unreachableNode", [1, 2].map(() => ({ type: "condition", condition: "pinned" }))],
    ["tooManyGroupIds", [{ type: "groupIds", groupIds: Array(501).fill("ab") }]],
    ["textTooLong", [{ type: "text", text: "x".repeat(1025) }]],
    ["tooManyNodes", [{ type: "any", children: [] }, ...Array(64).fill({ type: "text", text: "" })]],
    ["tooDeep", [...Array.from({ length: 8 }, (_, i) => ({ type: "not", child: i + 1 })), { type: "any", children: [] }]],
  ] as [string, ChatListViewQuery["filter"]][])("refuse a filter for %s", async (reason, filter) => {
    expect(await open({ view: "chats", filter })).toEqual(fail({ code: "InvalidChatListQuery", reason } as never));
  });
});

describe("the fake's chats", () => {
  it("are found by the text, in the chats and among the groups the user left, as by the core", async () => {
    const { backend, scopeId } = await signedIn();
    const { commands } = backend;
    const club = await idOf(backend, scopeId, "Book club");
    expect(await data(commands.searchChats(scopeId, "  friday "))).toEqual({
      chats: { view: "chats", filter: [{ type: "groupIds", groupIds: [club] }] },
      left: null,
      truncated: false,
    });
    const nothing = { chats: null, left: null, truncated: false };
    expect(await data(commands.searchChats(scopeId, " \n"))).toEqual(nothing);
    expect(await data(commands.searchChats(scopeId, "é".repeat(600)))).toEqual(nothing);
  });

  it("are pinned on top, in an order the user can change", async () => {
    const { backend, scopeId } = await signedIn();
    const { commands } = backend;
    const { titles, last } = await follow(backend, scopeId);
    const [trip = "", , club = ""] = last().rows.map((row) => row.row.groupIdHex);
    expect(await data(commands.setChatPinned(scopeId, club.toUpperCase(), true))).toEqual({ orderedGroupIds: [club, trip] });
    expect(titles().slice(0, 2)).toEqual(["Book club", "Weekend trip"]);
    expect(await data(commands.setPinnedChatOrder(scopeId, [trip, club]))).toEqual({ orderedGroupIds: [trip, club] });
    expect(last().rows.map((row) => row.row.pinnedPosition).slice(0, 3)).toEqual([0, 1, null]);
    expect(await commands.setPinnedChatOrder(scopeId, [trip])).toMatchObject({ error: { code: "InvalidChatPin" } });

    await commands.setGroupArchived(scopeId, trip, true);
    expect(await commands.setChatPinned(scopeId, trip, true)).toMatchObject({ error: { code: "InvalidChatPin" } });
    expect(await data(commands.setChatPinned(scopeId, club, false))).toEqual({ orderedGroupIds: [] });
    expect(await commands.setChatPinned(scopeId, "abcd", true)).toEqual(fail({ code: "UnknownGroup", groupIdHex: "abcd" }));
    expect(await commands.setChatPinned(scopeId, "zz", true)).toMatchObject({ error: { code: "InvalidHex" } });
  });

  it("are muted for a while, or until they are unmuted", async () => {
    const { backend, scopeId } = await signedIn();
    const { commands } = backend;
    const { last } = await follow(backend, scopeId);
    const ana = await idOf(backend, scopeId, "Ana");
    const row = () => last().rows.find(({ row }) => row.groupIdHex === ana);
    const until = Date.now() + 60 * 60_000;
    expect(await data(commands.setChatMuted(scopeId, ana, "oneHour"))).toMatchObject({ muted: true, mutedUntilMs: until });
    expect(row()).toMatchObject({ row: { muted: true }, actions: { canMute: false, canUnmute: true } });
    expect(row()?.offer.trailing).toContain("unmute");
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(row()).toMatchObject({ row: { muted: false, mutedUntilMs: null } });
    const muted = await data(commands.setChatMuted(scopeId, ana, "indefinitely"));
    expect(muted).toMatchObject({ muted: true, mutedUntilMs: null });
    expect(await data(commands.chatNotificationSettings(scopeId, ana))).toMatchObject({ muted: true });
    expect(await data(commands.clearChatMuted(scopeId, ana))).toMatchObject({ muted: false });
  });

  it("can be marked unread by hand, beside their unread messages", async () => {
    const { backend, scopeId } = await signedIn();
    const { commands } = backend;
    const unread = await follow(backend, scopeId, unfilteredQuery("unread"));
    const ben = await idOf(backend, scopeId, "Ben");
    expect(await data(commands.setChatManuallyUnread(scopeId, ben, true))).toMatchObject({ manuallyMarkedUnread: true });
    expect(unread.titles()).toEqual(["Ana", "Book club", "Ben"]);
    await commands.setChatManuallyUnread(scopeId, ben, false);
    expect(unread.titles()).toEqual(["Ana", "Book club"]);
    // Read from a row: the newest message, which clears the mark too.
    await commands.setChatManuallyUnread(scopeId, ben, true);
    await commands.markChatRead(scopeId, ben);
    const ana = await idOf(backend, scopeId, "Ana");
    await commands.markChatRead(scopeId, ana);
    expect(unread.titles()).toEqual(["Book club"]);
    expect(await data(commands.initializeChatReadState(scopeId, ben))).toMatchObject({ groupIdHex: ben });
  });

  it("that the account does not have are nothing to mark or read, as in MDK", async () => {
    const { backend, scopeId } = await signedIn();
    const { commands } = backend;
    expect(await commands.setChatManuallyUnread(scopeId, "abcd", true)).toEqual(ok(null));
    expect(await commands.initializeChatReadState(scopeId, "abcd")).toEqual(ok(null));
    const unknown = fail({ code: "UnknownGroup", groupIdHex: "abcd" });
    expect(await commands.setChatPinned(scopeId, "abcd", true)).toEqual(unknown);
    expect(await commands.setChatMuted(scopeId, "abcd", "oneHour")).toEqual(unknown);
    expect(await commands.markChatRead(scopeId, "abcd")).toEqual(ok(null));
    expect(await commands.clearChatMuted(scopeId, "abcd")).toEqual(unknown);
    expect(await commands.chatNotificationSettings(scopeId, "abcd")).toEqual(unknown);
    expect(await commands.setGroupArchived(scopeId, "abcd", true)).toEqual(unknown);
  });

  it("show no badge for an invitation", async () => {
    const { backend, scopeId } = await signedIn();
    const choir = await idOf(backend, scopeId, "Choir");
    await backend.commands.setChatManuallyUnread(scopeId, choir, true);
    expect(await data(backend.commands.presentedChatListRow(scopeId, choir))).toMatchObject({
      row: { manuallyMarkedUnread: false },
      preview: { type: "invitation" },
    });
    expect(await data(backend.commands.presentedChatListRow(scopeId, "abcd"))).toBeNull();
  });

  it("are found by the same query in a window, by its ids and when checked again", async () => {
    const { backend, scopeId } = await signedIn();
    const { commands } = backend;
    const ana = await idOf(backend, scopeId, "Ana");
    const ben = await idOf(backend, scopeId, "Ben");
    const query: ChatListViewQuery = {
      view: "chats",
      filter: [
        { type: "any", children: [1, 2] },
        { type: "condition", condition: "hasDraft" },
        { type: "groupIds", groupIds: [ana.toUpperCase()] },
      ],
    };
    expect((await follow(backend, scopeId, query)).titles()).toEqual(["Ana", "Ben"]);
    expect(await data(commands.chatListIds(scopeId, query))).toEqual([ana, ben]);
    const trip = await idOf(backend, scopeId, "Weekend trip");
    expect(await data(commands.revalidateChatListIds(scopeId, query, [ben.toUpperCase(), trip, ana, ben]))).toEqual([ben, ana]);
    expect(await commands.revalidateChatListIds(scopeId, query, ["no"])).toMatchObject({ error: { code: "InvalidHex" } });
  });

  it("belong to the account, and to the scope that is open", async () => {
    const { backend, scopeId } = await signedIn();
    const { commands } = backend;
    const ana = await idOf(backend, scopeId, "Ana");
    await commands.setGroupArchived(scopeId, ana, true);
    const other = await data(commands.activateAccountScope(bob.npub));
    expect((await follow(backend, other.scopeId)).titles()).toEqual(all);
    const closed = { status: "error", error: { code: "scopeClosed" } };
    expect(await commands.setChatPinned(scopeId, ana, true)).toEqual(closed);
    expect(await commands.chatListIds(scopeId, chats)).toEqual(closed);

    backend.setRuntimePhase("suspended");
    expect(await commands.chatListIds(other.scopeId, chats)).toMatchObject({ error: { code: "runtimeUnavailable" } });
    expect(await commands.chatNotificationSettings(other.scopeId, ana)).toMatchObject({
      error: { code: "runtimeUnavailable" },
    });
    expect((await commands.setChatPinned(other.scopeId, ana, true)).status).toBe("ok");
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
    await commands.chatListIds("1", { view: "chats", filter: [{ type: "groupIds", groupIds: ["ab"] }] });
    await commands.setChatMuted("1", "ab", "oneWeek");
    await commands.pageChatListWindow("2", "18446744073709551615", "backward", 50);
    expect(calls).toEqual([
      ["chat_list_ids", { scopeId: "1", query: { view: "chats", filter: [{ type: "groupIds", groupIds: ["ab"] }] } }],
      ["set_chat_muted", { scopeId: "1", groupIdHex: "ab", duration: "oneWeek" }],
      ["page_chat_list_window", { subId: "2", sequence: "18446744073709551615", direction: "backward", count: 50 }],
    ]);
  });

  it("answer with their errors, typed", async () => {
    mockIPC(() => Promise.reject({ code: "InvalidChatListQuery", reason: "tooDeep" }));
    const answer = await createTauriBackend().commands.chatListIds("1", chats);
    expect(answer).toEqual(fail({ code: "InvalidChatListQuery", reason: "tooDeep" }));
    expectTypeOf<Extract<Awaited<ReturnType<Commands["chatListIds"]>>, { status: "error" }>["error"]>().toEqualTypeOf<OpenError>();
    // A window's sequence is larger than JavaScript counts.
    expectTypeOf<ChatListWindowUpdate["sequence"]>().toEqualTypeOf<string>();
    // Pictures' keys are not on the wire.
    expectTypeOf<keyof NonNullable<PresentedChatRow["row"]["avatar"]>>().toEqualTypeOf<"imageHashHex" | "mediaType">();
  });
});
