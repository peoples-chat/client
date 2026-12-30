// SPDX-License-Identifier: AGPL-3.0-only
// The stub: it answers what the test gave and rejects the rest, and a subscription of it is followed as one of the
// core is (subscription.ts).
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import type { CallLogRevision, OpenError } from "../backend";
import { commands as generated } from "../bindings";
import { followSubscription } from "../subscription";
import { intercepted } from "./intercept";
import { type OpenName, type Shown, type Stub, stubBackend } from "./stub";

const about = { version: "1.2.3", mdkVersion: "0.24.0", mdkCommit: "abc" };

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** Lets promises settle without moving the clock. */
const settle = () => vi.advanceTimersByTimeAsync(0);

/** Follows the call log's changes of scope 7, and notes what the handlers were given. */
function follow(stub: Stub) {
  const seen: string[] = [];
  const stop = followSubscription<CallLogRevision>(stub, (channel) => stub.commands.openCallLogChanges("7", channel), {
    onSnapshot: ({ revision }, subId, reopened) => seen.push(`snapshot ${revision} ${subId !== ""} ${reopened}`),
    onUpdate: ({ revision }) => seen.push(`update ${revision}`),
    onError: (error) => seen.push(`error ${error instanceof Error ? "thrown" : (error as OpenError).code}`),
    onScopeClosed: () => seen.push("scope closed"),
  });
  return { seen, stop };
}

describe("a command", () => {
  it("answers what the test gave: a value, or what a function makes of the arguments", async () => {
    const stub = stubBackend({
      commands: {
        appInfo: about,
        releaseChosenFile: (handle) => handle === "mine",
        clearPastedKey: async (generation) => generation > 1,
      },
    });
    expect(await stub.commands.appInfo()).toEqual(about);
    expect(await stub.commands.releaseChosenFile("mine")).toBe(true);
    expect(await stub.commands.releaseChosenFile("another")).toBe(false);
    expect(await stub.commands.clearPastedKey(2)).toBe(true);
  });

  it("rejects when the test gave nothing for it, and says which", async () => {
    const stub = stubBackend({ commands: { appInfo: about } });
    await expect(stub.commands.runtimeState()).rejects.toThrow("not stubbed: runtimeState");
    await expect(stub.commands.openCallLogChanges("7", stub.channel(() => {}))).rejects.toThrow("not stubbed: openCallLogChanges");
  });

  it("is every command the core has, and no other", () => {
    expect(Object.keys(stubBackend().commands)).toEqual(Object.keys(generated));
  });

  it("is recorded, held and failed by the intercept over it", async () => {
    const stub = intercepted(stubBackend({ commands: { appInfo: about } }));
    stub.refuse("appInfo");
    await expect(stub.commands.appInfo()).rejects.toThrow("The back end refused the call.");
    expect(await stub.commands.appInfo()).toEqual(about);
    expect(stub.calls("appInfo")).toEqual([[], []]);
  });
});

describe("a subscription", () => {
  it("shows the snapshot the test gave, then what the test pushes, and each update is answered", async () => {
    const stub = stubBackend({ snapshots: { openCallLogChanges: { revision: 1 } } });
    const { seen } = follow(stub);
    await settle();
    stub.push("openCallLogChanges", { revision: 2 });
    stub.push("openCallLogChanges", { revision: 3 });
    expect(seen).toEqual(["snapshot 1 true false", "update 2", "update 3"]);
    await settle();

    const [open] = stub.subscriptions("openCallLogChanges");
    expect(open?.command).toBe("openCallLogChanges");
    expect(open?.args[0]).toBe("7");
    expect(open?.unanswered).toBe(0);
    expect(stub.subscriptions()).toHaveLength(1);
    expect(stub.subscriptions("openCallChanges")).toEqual([]);
  });

  it("shows what a function makes of the arguments it was opened with", async () => {
    const stub = stubBackend({ snapshots: { openCallLogChanges: (scopeId) => ({ revision: Number(scopeId) }) } });
    const { seen } = follow(stub);
    await settle();
    expect(seen).toEqual(["snapshot 7 true false"]);
  });

  it("can show nothing at first: null is a snapshot", async () => {
    const stub = stubBackend({ snapshots: { openCallPictures: null } });
    const opened = await stub.commands.openCallPictures("7", "call", stub.channel(() => {}));
    expect(opened).toEqual({ status: "ok", data: { subId: expect.any(String), snapshot: null } });
  });

  it("goes on after a failed read", async () => {
    const stub = stubBackend({ snapshots: { openCallLogChanges: { revision: 1 } } });
    const { seen } = follow(stub);
    await settle();
    const [open] = stub.subscriptions("openCallLogChanges");
    open?.fail({ code: "RuntimeBusy" });
    open?.update({ revision: 2 });
    expect(seen.slice(1)).toEqual(["error RuntimeBusy", "update 2"]);
    expect(stub.subscriptions()).toHaveLength(1);
  });

  it("is open no longer once it ended, and whoever follows it opens it again", async () => {
    const stub = stubBackend({ snapshots: { openCallLogChanges: { revision: 1 } } });
    const { seen } = follow(stub);
    await settle();
    const [before] = stub.subscriptions();
    before?.end();
    expect(stub.subscriptions()).toEqual([]);
    // What is sent to one that ended goes nowhere.
    before?.update({ revision: 9 });
    expect(before?.unanswered).toBe(0);

    await vi.advanceTimersByTimeAsync(250);
    const [after] = stub.subscriptions();
    expect(after?.subId).not.toBe(before?.subId);
    expect(seen).toEqual(["snapshot 1 true false", "snapshot 1 true true"]);
  });

  it("is closed by whoever stops following it", async () => {
    const stub = stubBackend({ snapshots: { openCallLogChanges: { revision: 1 } } });
    const { seen, stop } = follow(stub);
    await settle();
    stop();
    await settle();
    expect(stub.subscriptions()).toEqual([]);
    stub.push("openCallLogChanges", { revision: 2 });
    expect(seen).toEqual(["snapshot 1 true false"]);
  });

  it("is refused where the test gave the command itself, which comes first", async () => {
    const stub = stubBackend({
      commands: { openCallLogChanges: { status: "error", error: { code: "RuntimeBusy" } } },
      snapshots: { openCallLogChanges: { revision: 1 } },
    });
    const { seen } = follow(stub);
    await settle();
    expect(seen).toEqual(["error RuntimeBusy"]);
    expect(stub.subscriptions()).toEqual([]);
  });

  it("needs a channel of this back end", async () => {
    const stub = stubBackend({ snapshots: { openCallLogChanges: { revision: 1 } } });
    await expect(stub.commands.openCallLogChanges("7", "another")).rejects.toThrow("openCallLogChanges was called without a channel of this back end");
  });

  it("shows only a value of its type, as a command answers only one", () => {
    // @ts-expect-error a revision is a number
    stubBackend({ snapshots: { openCallLogChanges: { revision: "1" } } });
    // @ts-expect-error appInfo opens no subscription
    stubBackend({ snapshots: { appInfo: about } });
    // @ts-expect-error the version is missing
    stubBackend({ commands: { appInfo: { mdkVersion: "0.24.0", mdkCommit: "abc" } } });
  });

  it("is one of the commands that open one, by its type", () => {
    expectTypeOf<"openCallLogChanges">().toExtend<OpenName>();
    expectTypeOf<"appInfo">().not.toExtend<OpenName>();
    expectTypeOf<Shown<"openCallLogChanges">>().toEqualTypeOf<CallLogRevision>();
    expectTypeOf<Shown<"appInfo">>().toBeNever();
  });
});

describe("an event", () => {
  it("goes to whoever listens, until they stop", async () => {
    const stub = stubBackend();
    const seen: unknown[] = [];
    const stop = await stub.listen("appFocusChanged", (payload) => seen.push(payload));
    stub.emit("appFocusChanged", { focused: true });
    stop();
    stub.emit("appFocusChanged", { focused: false });
    expect(seen).toEqual([{ focused: true }]);
  });
});

describe("a picture's address", () => {
  it("is one that nothing answers, unless the test says where pictures are", () => {
    const stub = stubBackend();
    expect(stub.avatarUrl("ana.png")).toBe("stub:avatar/ana.png");
    expect(stub.stickerUrl("7", "cat")).toBe("stub:sticker/7/cat");
    const given = stubBackend({ addresses: { avatarUrl: (path) => `/pictures/${path}` } });
    expect(given.avatarUrl("ana.png")).toBe("/pictures/ana.png");
    expect(given.stickerUrl("7", "cat")).toBe("stub:sticker/7/cat");
  });

  it("has no GIF from elsewhere unless the test gives one", async () => {
    await expect(stubBackend().remoteGif("https://example.com/a.gif", new AbortController().signal)).rejects.toThrow("not stubbed: remoteGif");
  });
});
