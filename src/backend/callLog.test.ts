// SPDX-License-Identifier: AGPL-3.0-only
// The call log over the fake, and what the real commands send. The rules are those of core/crates/domain/src/calls/history.rs
// (#999), whose own tests are history_tests.rs and tests/calls.rs.
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CallLogCursor, CallLogEntry, CallLogPage, CallLogRevision, SubscriptionMessage } from "./backend";
import { unwrap } from "./call";
import { createFakeBackend, FAKE_CONNECT_MS, fakePeople } from "./fake";
import { callLogPage, RING_TIMEOUT_MS } from "./fake/areas/calls";
import { createTauriBackend } from "./tauri";

const alice = fakePeople[0];
const ana = fakePeople[1];
if (!alice || !ana) throw new Error("the fake knows nobody");
/** The fake's second chat is a direct chat with Ana. */
const DIRECT = (2).toString(16).padStart(32, "0");

afterEach(() => {
  clearMocks();
  vi.useRealTimers();
});

async function active() {
  const backend = createFakeBackend();
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(alice?.accountIdHex ?? ""));
  const revisions: number[] = [];
  const channel = backend.channel((message: SubscriptionMessage<CallLogRevision>) => {
    if (message.type !== "update") return;
    revisions.push(message.data.revision);
    void backend.commands.ackSubscription(message.subId);
  });
  const opened = await unwrap(backend.commands.openCallLogChanges(scopeId, channel));
  return { backend, commands: backend.commands, scopeId, revisions, snapshot: opened.snapshot };
}

const entry = (callId: string, startedAtMs: number, change: Partial<CallLogEntry> = {}): CallLogEntry => ({
  callId,
  groupIdHex: DIRECT,
  direction: "outgoing",
  video: false,
  outcome: "answered",
  startedAtMs,
  durationSecs: 60,
  peerAccountIdHex: ana?.accountIdHex ?? null,
  ...change,
});

describe("the call log over the fake", () => {
  it("has every call that ended, as the back end makes its rows, and says that it changed", async () => {
    vi.useFakeTimers();
    const { backend, commands, scopeId, revisions, snapshot } = await active();
    expect(await unwrap(commands.callLog(scopeId, {}))).toEqual({ entries: [], next: null });

    // Ana calls and Alice takes it for 90 seconds.
    const taken = backend.calling.ring({ video: true }) ?? "";
    await unwrap(commands.acceptCall(scopeId, taken));
    await vi.advanceTimersByTimeAsync(FAKE_CONNECT_MS + 89_000);
    await unwrap(commands.endCall(scopeId, taken));
    // Ana calls again and nobody answers; Alice calls and hangs up herself.
    const missed = backend.calling.ring() ?? "";
    await vi.advanceTimersByTimeAsync(RING_TIMEOUT_MS);
    const own = await unwrap(commands.startCall(scopeId, DIRECT, false));
    await vi.advanceTimersByTimeAsync(1_000);
    await unwrap(commands.endCall(scopeId, own.callId));
    // Ana calls and Alice declines.
    const declined = backend.calling.ring() ?? "";
    await vi.advanceTimersByTimeAsync(1_000);
    await unwrap(commands.declineCall(scopeId, declined));

    const { entries } = await unwrap(commands.callLog(scopeId, {}));
    expect(entries.map(({ callId, direction, outcome }) => [callId, direction, outcome])).toEqual([
      [declined, "incoming", "declined"],
      [own.callId, "outgoing", "notAnswered"],
      [missed, "incoming", "missed"],
      [taken, "incoming", "answered"],
    ]);
    expect(entries[3]).toMatchObject({ video: true, durationSecs: 90, peerAccountIdHex: ana.accountIdHex, groupIdHex: DIRECT });
    expect(entries[1]).toMatchObject({ durationSecs: null, peerAccountIdHex: null });
    expect(revisions.length).toBe(4);
    expect(revisions.every((revision) => revision > snapshot.revision)).toBe(true);

    const onlyMissed = await unwrap(commands.callLog(scopeId, { missedOnly: true }));
    expect(onlyMissed.entries.map(({ callId }) => callId)).toEqual([missed]);
  });

  it("is paged newest first, without gaps or repeats", async () => {
    const { backend, commands, scopeId } = await active();
    backend.calling.log(Array.from({ length: 7 }, (_, index) => entry(`k${index}`, 1_000 * (index % 3))));
    const seen: string[] = [];
    let after: CallLogCursor | null = null;
    for (let page = 0; page < 5; page += 1) {
      const got: CallLogPage = await unwrap(commands.callLog(scopeId, { limit: 3, after }));
      seen.push(...got.entries.map(({ callId }) => callId));
      if (!got.next) break;
      after = got.next;
    }
    expect(seen).toEqual(["k5", "k2", "k4", "k1", "k6", "k3", "k0"]);
  });

  it("narrows to one chat and keeps a page between 1 and 200 rows", () => {
    const rows = Array.from({ length: 260 }, (_, index) => entry(`k${index}`, index, { groupIdHex: index % 2 ? DIRECT : "ab" }));
    expect(callLogPage(rows, {}).entries).toHaveLength(50);
    expect(callLogPage(rows, { limit: 0 }).entries).toHaveLength(1);
    expect(callLogPage(rows, { limit: 1_000 }).entries).toHaveLength(200);
    const one = callLogPage(rows, { groupIdHex: DIRECT.toUpperCase(), limit: 200 });
    expect(one.entries).toHaveLength(130);
    expect(one.entries.every(({ groupIdHex }) => groupIdHex === DIRECT)).toBe(true);
  });

  it("refuses a chat id that is not hex, and another account's scope", async () => {
    const { commands, scopeId } = await active();
    expect(await commands.callLog(scopeId, { groupIdHex: "xyz" })).toMatchObject({ error: { code: "InvalidHex" } });
    await unwrap(commands.activateAccountScope(ana.accountIdHex));
    const closed = { status: "error", error: { code: "scopeClosed" } };
    expect(await commands.callLog(scopeId, {})).toMatchObject(closed);
    expect(await commands.openCallLogChanges(scopeId, "channel-9")).toMatchObject(closed);
  });
});

describe("the real call log commands", () => {
  it("send what Rust takes", async () => {
    const calls: [string, unknown][] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return null;
    });
    const { commands } = createTauriBackend();
    await commands.callLog("1", { missedOnly: true, after: { startedAtMs: 5, callId: "k" }, limit: 50 });
    await commands.callLog("1", { groupIdHex: DIRECT });
    expect(calls).toEqual([
      ["call_log", { scopeId: "1", query: { missedOnly: true, after: { startedAtMs: 5, callId: "k" }, limit: 50 } }],
      ["call_log", { scopeId: "1", query: { groupIdHex: DIRECT } }],
    ]);
  });
});
