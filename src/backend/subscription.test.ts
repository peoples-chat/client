// SPDX-License-Identifier: AGPL-3.0-only
// Following subscriptions and switching accounts, over the fake and over the real front-end side of Tauri.
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import type { Commands, OpenError, OpenResult } from "./backend";
import { createFakeBackend, type FakeBackend, fakePeople } from "./fake";
import { followSubscription, type Open } from "./subscription";
import { createTauriBackend } from "./tauri";

const [alice] = fakePeople;
if (!alice) throw new Error("the fake knows nobody");

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  clearMocks();
  vi.useRealTimers();
});

/** Lets promises settle without moving the clock. */
const settle = () => vi.advanceTimersByTimeAsync(0);

/** Follows a fake subscription of texts, and notes what its handlers were given. */
function follow(backend: FakeBackend, open?: Open<string>) {
  const seen: string[] = [];
  let opens = 0;
  const stop = followSubscription<string>(
    backend,
    open ??
      (async (channel, reopening) => {
        opens += 1;
        return backend.openSubscription(null, channel, `${reopening ? "again" : "first"} ${opens}`);
      }),
    {
      onSnapshot: (snapshot, subId, reopened) => seen.push(`snapshot ${snapshot} ${subId !== ""} ${reopened}`),
      onUpdate: (data) => seen.push(`update ${data}`),
      onError: (error) => seen.push(`error ${error instanceof Error ? "thrown" : (error as OpenError).code}`),
      onScopeClosed: () => seen.push("scope closed"),
    },
  );
  return { seen, stop, opens: () => opens };
}

function only(backend: FakeBackend): string {
  const open = backend.openSubscriptions();
  expect(open).toHaveLength(1);
  return open[0]?.subId ?? "";
}

describe("a followed subscription", () => {
  it("shows the snapshot, then each update, and answers each", async () => {
    const backend = createFakeBackend();
    const { seen } = follow(backend);
    await settle();
    const subId = only(backend);
    backend.sendUpdate(subId, "a");
    backend.sendUpdate(subId, "b");
    await settle();
    expect(seen).toEqual(["snapshot first 1 true false", "update a", "update b"]);
    expect(backend.openSubscriptions()[0]?.unanswered).toBe(0);
  });

  it("keeps what comes before the answer of the open command for after the snapshot", async () => {
    const backend = createFakeBackend();
    const { seen } = follow(backend, async (channel) => {
      const opened = backend.openSubscription(null, channel, "first");
      if (opened.status === "ok") backend.sendUpdate(opened.data.subId, "early");
      return opened;
    });
    await settle();
    expect(seen).toEqual(["snapshot first true false", "update early"]);
    expect(backend.openSubscriptions()[0]?.unanswered).toBe(0);
  });

  it("is opened again when it ends, and starts over from the new snapshot", async () => {
    const backend = createFakeBackend();
    const { seen } = follow(backend);
    await settle();
    const before = only(backend);
    backend.endSubscription(before);
    await vi.advanceTimersByTimeAsync(249);
    expect(backend.openSubscriptions()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    const after = only(backend);
    expect(after).not.toBe(before);
    backend.sendUpdate(before, "late");
    backend.sendUpdate(after, "new");
    expect(seen).toEqual(["snapshot first 1 true false", "snapshot again 2 true true", "update new"]);
  });

  it("says why when it ends with an error", async () => {
    const backend = createFakeBackend();
    const { seen, opens } = follow(backend);
    await settle();
    backend.endSubscription(only(backend), { code: "TransportClosed" });
    expect(seen.at(-1)).toBe("error TransportClosed");
    await vi.advanceTimersByTimeAsync(250);
    expect(opens()).toBe(2);
  });

  it("goes on after a failed read", async () => {
    const backend = createFakeBackend();
    const { seen, opens } = follow(backend);
    await settle();
    const subId = only(backend);
    backend.failSubscription(subId, { code: "RuntimeBusy" });
    backend.sendUpdate(subId, "a");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(seen.slice(1)).toEqual(["error RuntimeBusy", "update a"]);
    expect(opens()).toBe(1);
  });

  it("waits longer after each failure, up to four seconds, and starts over once it opened", async () => {
    const backend = createFakeBackend();
    const at: number[] = [];
    const start = Date.now();
    let failing = true;
    follow(backend, async (channel) => {
      at.push(Date.now() - start);
      if (failing) return { status: "error", error: { code: "RuntimeBusy" } };
      return backend.openSubscription(null, channel, "first");
    });
    await vi.advanceTimersByTimeAsync(16_000);
    const waits = at.slice(1).map((time, index) => time - (at[index] ?? 0));
    expect(waits).toEqual([250, 500, 1000, 2000, 4000, 4000, 4000]);

    failing = false;
    await vi.advanceTimersByTimeAsync(4000);
    const opened = at.length;
    backend.endSubscription(only(backend));
    await vi.advanceTimersByTimeAsync(250);
    expect(at).toHaveLength(opened + 1);
  });

  it("is tried again when the call itself is refused", async () => {
    const backend = createFakeBackend();
    let opens = 0;
    const { seen } = follow(backend, async (channel) => {
      opens += 1;
      if (opens === 1) throw new TypeError("refused");
      return backend.openSubscription(null, channel, "first");
    });
    await settle();
    expect(seen).toEqual(["error thrown"]);
    await vi.advanceTimersByTimeAsync(250);
    expect(seen).toEqual(["error thrown", "snapshot first true false"]);
  });

  it("comes back when the runtime does", async () => {
    const backend = createFakeBackend();
    const { seen } = follow(backend);
    await settle();
    backend.setRuntimePhase("suspending");
    backend.setRuntimePhase("suspended");
    expect(backend.openSubscriptions()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(seen.at(-1)).toBe("error runtimeUnavailable");
    backend.setRuntimePhase("starting");
    backend.setRuntimePhase("running");
    await vi.advanceTimersByTimeAsync(4000);
    expect(seen.at(-1)).toMatch(/^snapshot again/);
  });

  it("is closed when it is stopped, and handles nothing afterwards", async () => {
    const backend = createFakeBackend();
    const { seen, stop } = follow(backend);
    await settle();
    const subId = only(backend);
    stop();
    backend.sendUpdate(subId, "late");
    await settle();
    expect(backend.openSubscriptions()).toEqual([]);
    expect(seen).toEqual(["snapshot first 1 true false"]);
    stop();
  });

  it("is closed when it was stopped while it was being opened", async () => {
    const backend = createFakeBackend();
    let answer: (result: OpenResult<string>) => void = () => {};
    const { seen, stop } = follow(
      backend,
      (channel) =>
        new Promise((resolve) => {
          answer = () => resolve(backend.openSubscription(null, channel, "first"));
        }),
    );
    stop();
    answer({ status: "error", error: { code: "RuntimeBusy" } });
    await settle();
    expect(backend.openSubscriptions()).toEqual([]);
    expect(seen).toEqual([]);
  });

  it("is not opened again when it is stopped while it waits", async () => {
    const backend = createFakeBackend();
    const { stop, opens } = follow(backend);
    await settle();
    backend.endSubscription(only(backend));
    stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(opens()).toBe(1);
  });

  it("can be stopped by its own error handler", async () => {
    const backend = createFakeBackend();
    let opens = 0;
    const stop: () => void = followSubscription<string>(
      backend,
      async () => {
        opens += 1;
        return { status: "error", error: { code: "RuntimeBusy" } };
      },
      { onSnapshot: () => {}, onUpdate: () => {}, onError: () => stop() },
    );
    await vi.advanceTimersByTimeAsync(10_000);
    expect(opens).toBe(1);
  });
});

describe("the active account's scope", () => {
  async function activate(backend: FakeBackend, accountRef: string) {
    const result = await backend.commands.activateAccountScope(accountRef);
    if (result.status === "error") throw new Error(result.error.code);
    return result.data;
  }

  it("is kept by the same account, in any form of its name", async () => {
    const backend = createFakeBackend();
    const scope = await activate(backend, alice.npub);
    expect(scope.accountIdHex).toBe(alice.accountIdHex);
    expect(await activate(backend, alice.accountIdHex)).toEqual(scope);
  });

  it("is refused for an unknown account", async () => {
    const result = await createFakeBackend().commands.activateAccountScope("nobody");
    expect(result).toEqual({ status: "error", error: { code: "UnknownAccount", accountRef: "nobody" } });
    expectTypeOf<Extract<typeof result, { status: "error" }>["error"]>().toEqualTypeOf<OpenError>();
  });

  it("takes its subscriptions with it, and leaves those of no account", async () => {
    const backend = createFakeBackend();
    const { scopeId } = await activate(backend, alice.npub);
    const scoped = follow(backend, async (channel) => backend.openSubscription(scopeId, channel, "scoped"));
    follow(backend);
    await settle();
    expect(backend.openSubscriptions().map((open) => open.scopeId)).toEqual([scopeId, null]);
    await backend.commands.deactivateAccountScope();
    expect(backend.openSubscriptions().map((open) => open.scopeId)).toEqual([null]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(scoped.seen).toEqual(["snapshot scoped true false"]);
    expect((await activate(backend, alice.npub)).scopeId).not.toBe(scopeId);
  });

  it("is not tried again once it closed", async () => {
    const backend = createFakeBackend();
    const { scopeId } = await activate(backend, alice.npub);
    await backend.commands.deactivateAccountScope();
    let opens = 0;
    const { seen } = follow(backend, async (channel) => {
      opens += 1;
      return backend.openSubscription(scopeId, channel, "scoped");
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(seen).toEqual(["scope closed"]);
    expect(opens).toBe(1);
  });
});

describe("over Tauri", () => {
  it("messages come over a channel in order, and each update is answered", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return null;
    });
    const backend = createTauriBackend();
    let deliver: (index: number, message: unknown) => void = () => {};
    const seen: string[] = [];
    const stop = followSubscription<string>(
      backend,
      async (channel) => {
        // What Rust takes for a channel.
        expect(channel).toMatch(/^__CHANNEL__:\d+$/);
        const id = Number(channel.split(":")[1]);
        const internals = (window as unknown as { __TAURI_INTERNALS__: { runCallback(id: number, data: unknown): void } })
          .__TAURI_INTERNALS__;
        deliver = (index, message) => internals.runCallback(id, { index, message });
        return { status: "ok", data: { subId: "7", snapshot: "first" } };
      },
      { onSnapshot: (text) => seen.push(text), onUpdate: (text) => seen.push(text) },
    );
    await settle();
    deliver(1, { type: "update", subId: "7", data: "b" });
    deliver(0, { type: "update", subId: "7", data: "a" });
    await settle();
    expect(seen).toEqual(["first", "a", "b"]);
    stop();
    await settle();
    expect(calls).toEqual([
      ["ack_subscription", { subId: "7" }],
      ["ack_subscription", { subId: "7" }],
      ["close_subscription", { subId: "7" }],
    ]);
  });

  it("the scope commands answer with Rust's errors", async () => {
    const error: OpenError = { code: "scopeClosed" };
    mockIPC(() => Promise.reject(error));
    const { commands }: { commands: Commands } = createTauriBackend();
    expect(await commands.activateAccountScope("alice")).toEqual({ status: "error", error });
  });
});
