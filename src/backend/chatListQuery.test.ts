// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-mac/whitenoise-macTests/ChatListSearchTests.swift
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenCommandResult } from "./backend";
import {
  isRetryableWindowError,
  isTextSearch,
  MAX_SEARCH_BYTES,
  MAX_SHOWN_MATCHES,
  mutedUntilMs,
  REVALIDATION_RETRY,
  searchQuery,
  searchWindowQuery,
  truncated,
  unfilteredQuery,
  untilListReady,
} from "./chatListQuery";

describe("a search", () => {
  it("is for titles and messages, in the tab's view", () => {
    expect(searchQuery("  lunch ", "archived")).toEqual({
      view: "archived",
      filter: [
        { type: "any", children: [1, 2] },
        { type: "text", text: "lunch" },
        { type: "messageText", text: "lunch" },
      ],
    });
  });

  it("also has to meet the tab's condition", () => {
    expect(searchQuery("lunch", "chats", "pendingInvite")?.filter.slice(0, 3)).toEqual([
      { type: "all", children: [1, 2] },
      { type: "condition", condition: "pendingInvite" },
      { type: "any", children: [3, 4] },
    ]);
  });

  it("is none when the text is blank", () => {
    expect(searchQuery("  \n", "chats")).toBeUndefined();
  });

  it("is cut to what MDK takes, and never inside a character", () => {
    const query = searchQuery("é".repeat(600), "chats");
    const texts = (query?.filter ?? []).flatMap((node) => ("text" in node ? [node.text] : []));
    expect(texts).toEqual([0, 1].map(() => "é".repeat(MAX_SEARCH_BYTES / 2)));
    expect(truncated("ab👩‍👩‍👧", 5)).toBe("ab");
    expect(truncated("ab", 2)).toBe("ab");
  });

  it("is told apart from the whole list of a tab", () => {
    const search = searchQuery("x", "chats");
    expect(search && isTextSearch(search)).toBe(true);
    expect(isTextSearch(unfilteredQuery("chats", "pendingInvite"))).toBe(false);
    expect(unfilteredQuery("left")).toEqual({ view: "left", filter: [] });
  });

  it("shows the first matches in a window, as many as MDK takes", () => {
    const ids = Array.from({ length: MAX_SHOWN_MATCHES + 1 }, (_, index) => String(index));
    const shown = { type: "groupIds", groupIds: ids.slice(0, 500) };
    expect(searchWindowQuery(ids, "chats")).toEqual({ view: "chats", filter: [shown] });
    expect(searchWindowQuery(ids, "chats", "pendingInvite").filter).toEqual([
      { type: "all", children: [1, 2] },
      { type: "condition", condition: "pendingInvite" },
      shown,
    ]);
  });
});

describe("reading until the list is ready", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const notReady = { status: "error", error: { code: "ChatPresentationNotReady" } } as const;
  const ready: OpenCommandResult<string> = { status: "ok", data: "ids" };

  it("asks again, waiting twice as long each time", async () => {
    const answers: OpenCommandResult<string>[] = [notReady, notReady, notReady, ready];
    const at: number[] = [];
    const begun = Date.now();
    const answer = untilListReady(async () => {
      at.push(Date.now() - begun);
      return answers.shift() ?? ready;
    });
    await vi.runAllTimersAsync();
    expect(await answer).toEqual(ready);
    expect(at).toEqual([0, 250, 750, 1750]);
  });

  it.each([
    [{}, 8],
    [REVALIDATION_RETRY, 4],
  ])("gives up with %j after %i attempts", async (retry, attempts) => {
    const read = vi.fn(async (): Promise<OpenCommandResult<string>> => notReady);
    const answer = untilListReady(read, retry);
    await vi.runAllTimersAsync();
    expect(await answer).toEqual(notReady);
    expect(read).toHaveBeenCalledTimes(attempts);
  });

  it("does not repeat any other error", async () => {
    const read = vi.fn(async (): Promise<OpenCommandResult<string>> => ({ status: "error", error: { code: "scopeClosed" } }));
    expect((await untilListReady(read)).status).toBe("error");
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("stops when nobody needs it any more", async () => {
    const abort = new AbortController();
    const read = vi.fn(async (): Promise<OpenCommandResult<string>> => notReady);
    const answer = untilListReady(read, { signal: abort.signal });
    await vi.advanceTimersByTimeAsync(0);
    abort.abort();
    expect(await answer).toEqual(notReady);
    expect(read).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("a window's failure", () => {
  it.each(["ChatWindowInvalidLimit", "ChatWindowAnchorOutside"] as const)("is final for %s", (code) => {
    expect(isRetryableWindowError({ code })).toBe(false);
  });

  it("is final for a query MDK cannot run", () => {
    expect(isRetryableWindowError({ code: "ChatWindowQuery", details: "" })).toBe(false);
    expect(isRetryableWindowError({ code: "InvalidChatListQuery", reason: "tooDeep" })).toBe(false);
  });

  it("can pass otherwise", () => {
    expect(isRetryableWindowError({ code: "ChatWindowStale" })).toBe(true);
    expect(isRetryableWindowError({ code: "ChatPresentationNotReady" })).toBe(true);
    expect(isRetryableWindowError(new Error("thrown"))).toBe(true);
  });
});

describe("a mute", () => {
  it("lasts an hour, eight hours, a week or until it is taken off", () => {
    expect(mutedUntilMs("oneHour", 1000.9)).toBe(3_601_000);
    expect(mutedUntilMs("eightHours", 0)).toBe(28_800_000);
    expect(mutedUntilMs("oneWeek", 0)).toBe(604_800_000);
    expect(mutedUntilMs("indefinitely", 0)).toBeNull();
  });
});
