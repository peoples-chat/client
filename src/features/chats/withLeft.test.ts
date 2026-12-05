// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { PresentedChatRow } from "../../backend/backend";
import type { ChatListState } from "../../backend/chatList";
import { chatId, fakeChat } from "./fixtures";
import { compareRows, leftQuery, mergeLeft } from "./withLeft";

const now = Date.UTC(2026, 11, 3, 12);
const HOUR = 3_600_000;

/** Chat `number`, `hours` old; `pinnedPosition` pins it. Only its row is compared. */
const chat = (number: number, hours: number, pinnedPosition?: number): PresentedChatRow =>
  fakeChat(
    {
      title: `Chat ${number}`,
      message: "Hi",
      row: pinnedPosition === undefined ? {} : { pinned: true, pinnedPosition },
    },
    number,
    now,
    hours * HOUR,
  ) as unknown as PresentedChatRow;

function state(rows: PresentedChatRow[],more: { before?: boolean; after?: boolean } = {}): ChatListState {
  return {
    subId: "s",
    sequence: "1",
    view: "chats",
    rows,
    hasMoreBefore: more.before ?? false,
    hasMoreAfter: more.after ?? false,
    anchor: { type: "top" },
  } as unknown as ChatListState;
}

const ids = (list: ChatListState) => list.rows.map(({ row }) => row.groupIdHex);

describe("MDK's order of rows", () => {
  it("is pinned first by place, then newest activity, then the group id", () => {
    const rows = [chat(1, 5), chat(2, 1), chat(3, 9, 1), chat(4, 9, 0), chat(5, 1)];
    expect([...rows].sort(compareRows).map(({ row }) => row.groupIdHex)).toEqual([4, 3, 2, 5, 1].map(chatId));
  });
});

describe("the groups you left among the chats", () => {
  it("fall where their activity puts them, and each window keeps its order", () => {
    const merged = mergeLeft(state([chat(1, 1), chat(2, 5), chat(3, 10)]), state([chat(8, 3), chat(9, 20)]));
    expect(ids(merged)).toEqual([1, 8, 2, 3, 9].map(chatId));
  });

  it("wait at either end until the chats' window reaches them", () => {
    const left = state([chat(7, 0.5), chat(8, 3), chat(9, 20)]);
    const middle = mergeLeft(state([chat(1, 1), chat(2, 5)], { before: true, after: true }), left);
    expect(ids(middle)).toEqual([1, 8, 2].map(chatId));
    expect(middle.hasMoreBefore).toBe(true);
    expect(middle.hasMoreAfter).toBe(true);
  });

  it("go on past the last chat while their own window has more", () => {
    const merged = mergeLeft(state([chat(1, 1)]), state([chat(9, 20)], { after: true }));
    expect(ids(merged)).toEqual([1, 9].map(chatId));
    expect(merged.hasMoreAfter).toBe(true);
  });

  it("are all there without any chat, and nothing changes without them", () => {
    expect(ids(mergeLeft(state([]), state([chat(9, 20)])))).toEqual([chatId(9)]);
    const chats = state([chat(1, 1)]);
    expect(mergeLeft(chats, null)).toBe(chats);
    expect(mergeLeft(chats, state([]))).toBe(chats);
  });

  it("keep the anchor on its chat, at its place among the rows shown", () => {
    const chats = {
      ...state([chat(1, 1), chat(2, 5)]),
      anchor: { type: "retained", groupIdHex: chatId(2), index: 1 },
    } as ChatListState;
    expect(mergeLeft(chats, state([chat(8, 3)])).anchor).toEqual({ type: "retained", groupIdHex: chatId(2), index: 2 });
  });

  it("that are archived, as a declined request is, go with the archived chats and not among the others", () => {
    const declined = { ...chat(8, 3), row: { ...chat(8, 3).row, archived: true } } as PresentedChatRow;
    const left = state([declined, chat(9, 20)]);
    expect(ids(mergeLeft(state([chat(1, 1), chat(2, 5)]), left))).toEqual([1, 2, 9].map(chatId));
    expect(ids(mergeLeft(state([chat(5, 1)]), left, true))).toEqual([5, 8].map(chatId));
  });

  it("come from the Left view with the same filter, for the Chats and Archived views", () => {
    const filter = [{ type: "condition" as const, condition: "group" as const }];
    expect(leftQuery({ view: "chats", filter })).toEqual({ view: "left", filter });
    expect(leftQuery({ view: "archived", filter: [] })).toEqual({ view: "left", filter: [] });
    expect(leftQuery({ view: "unread", filter: [] })).toBeNull();
  });
});
