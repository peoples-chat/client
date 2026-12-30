// SPDX-License-Identifier: AGPL-3.0-only
// Calls over the fake, and what the real commands send. The rules are those of core/crates/calls/src/machine.rs (#993).
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { userFacingError } from "../i18n/userFacingError";
import type { CallList, CallSignal, SubscriptionMessage } from "./backend";
import { unwrap } from "./call";
import { createFakeBackend, fakePeople } from "./fake";
import { RING_TIMEOUT_MS } from "./fake/areas/calls";
import { createTauriBackend } from "./tauri";

const alice = fakePeople[0];
if (!alice) throw new Error("the fake knows nobody");
/** The fake's first chat is a group ("Weekend trip"), its second a direct chat ("Ana"). */
const GROUP = (1).toString(16).padStart(32, "0");
const DIRECT = (2).toString(16).padStart(32, "0");

afterEach(() => {
  clearMocks();
  vi.useRealTimers();
});

async function active() {
  const backend = createFakeBackend();
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(alice?.accountIdHex ?? ""));
  return { commands: backend.commands, backend, scopeId };
}

describe("calls over the fake", () => {
  it("ring the other person of a direct chat, and end when hung up", async () => {
    const { commands, backend, scopeId } = await active();
    const updates: CallList[] = [];
    const channel = backend.channel((message: SubscriptionMessage<CallList>) => {
      if (message.type === "update") updates.push(message.data);
    });
    const opened = await unwrap(commands.openCallChanges(scopeId, channel));
    expect(opened.snapshot).toEqual({ calls: [], screen: null });

    const call = await unwrap(commands.startCall(scopeId, DIRECT, false));
    expect(call).toMatchObject({ groupIdHex: DIRECT, direction: "outgoing", video: false, state: { type: "offering" } });
    expect(call.callId).toMatch(/^[0-9a-f-]{36}$/);
    expect(updates.at(-1)?.calls).toEqual([call]);

    expect(await commands.startCall(scopeId, DIRECT, true)).toEqual({
      status: "error",
      error: { code: "Call", problem: "busy" },
    });
    expect(await commands.acceptCall(scopeId, call.callId)).toMatchObject({ error: { code: "Call", problem: "wrongState" } });
    const offer: CallSignal = { type: "offer", sdp: "v=0", candidates: [] };
    expect(await commands.sendCallSignal(scopeId, call.callId, offer)).toMatchObject({ error: { problem: "wrongState" } });

    await unwrap(commands.endCall(scopeId, call.callId));
    expect(updates.length).toBeGreaterThanOrEqual(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await commands.endCall(scopeId, call.callId)).toMatchObject({ error: { code: "Call", problem: "notFound" } });
  });

  it("call a group too, a mesh of up to four (#1013): who rang is this account, and nobody is in it yet", async () => {
    const { commands, scopeId } = await active();
    const call = await unwrap(commands.startCall(scopeId, GROUP, true));
    expect(call).toMatchObject({ group: true, direction: "outgoing", participants: [], state: { type: "offering" } });
  });

  it("let a group call go on without this account once it leaves, and refuse a fifth person", async () => {
    vi.useFakeTimers();
    const { backend, scopeId } = await active();
    let latest: CallList | undefined;
    const channel = backend.channel((message: SubscriptionMessage<CallList>) => {
      if (message.type === "update") {
        latest = message.data;
        void backend.commands.ackSubscription(message.subId);
      }
    });
    await unwrap(backend.commands.openCallChanges(scopeId, channel));
    const callId = backend.calling.play("group") ?? "";
    expect(callId).not.toBe("");
    await vi.advanceTimersByTimeAsync(3_000);
    const inCall = () => latest?.calls.find((call) => call.callId === callId);
    expect(inCall()?.participants).toHaveLength(2);
    expect(inCall()?.media).toBe("connected");
    await unwrap(backend.commands.endCall(scopeId, callId));
    await vi.advanceTimersByTimeAsync(0);
    expect(inCall()?.state).toEqual({ type: "joinable", reason: "user_hangup" });
    // Two more join: four are in it, and this account cannot join again.
    const [, , , third, fourth] = fakePeople;
    backend.calling.join(callId, third?.accountIdHex ?? "");
    backend.calling.join(callId, fourth?.accountIdHex ?? "");
    expect(await backend.commands.acceptCall(scopeId, callId)).toEqual({
      status: "error",
      error: { code: "Call", problem: "full" },
    });
    backend.calling.leave(callId, fourth?.accountIdHex ?? "");
    await unwrap(backend.commands.acceptCall(scopeId, callId));
    await vi.advanceTimersByTimeAsync(0);
    expect(inCall()?.state).toEqual({ type: "connecting" });
  });

  it("ring out after 30 seconds unanswered", async () => {
    vi.useFakeTimers();
    const { commands, backend, scopeId } = await active();
    let latest: CallList | undefined;
    const channel = backend.channel((message: SubscriptionMessage<CallList>) => {
      if (message.type === "update") {
        latest = message.data;
        void backend.commands.ackSubscription(message.subId);
      }
    });
    await unwrap(commands.openCallChanges(scopeId, channel));
    const call = await unwrap(commands.startCall(scopeId, DIRECT, false));
    expect(RING_TIMEOUT_MS).toBe(30_000);
    vi.advanceTimersByTime(RING_TIMEOUT_MS);
    expect(latest?.calls.find(({ callId }) => callId === call.callId)?.state).toEqual({ type: "ended", reason: "timeout" });
  });

  it("leave the line of a call that is over in its chat, as the back end's window (#997)", async () => {
    vi.useFakeTimers();
    const { commands, backend, scopeId } = await active();
    const lines = async () => {
      const opened = await unwrap(
        commands.openConversationWindow(scopeId, DIRECT, { type: "latest" }, null, 0, backend.channel(() => {})),
      );
      return opened.snapshot.upserts.flatMap((message) => (message.call ? [{ kind: message.timeline.kind, ...message.call }] : []));
    };
    await unwrap(commands.openCallChanges(scopeId, backend.channel(() => {})));

    const rangOut = await unwrap(commands.startCall(scopeId, DIRECT, false));
    vi.advanceTimersByTime(RING_TIMEOUT_MS);
    const answered = await unwrap(commands.startCall(scopeId, DIRECT, true));
    backend.calling.answer(answered.callId);
    vi.advanceTimersByTime(65_000);
    await unwrap(commands.endCall(scopeId, answered.callId));
    const incoming = backend.calling.ring() ?? "";
    await unwrap(commands.declineCall(scopeId, incoming));

    const own = alice?.accountIdHex;
    const ana = fakePeople[1]?.accountIdHex;
    expect(await lines()).toEqual([
      { kind: 10, callId: rangOut.callId, caller: own, video: false, outcome: "missed", durationSecs: null },
      { kind: 10, callId: answered.callId, caller: own, video: true, outcome: "answered", durationSecs: 65 },
      { kind: 10, callId: incoming, caller: ana, video: false, outcome: "declined", durationSecs: null },
    ]);
  });

  it("answer only the active account's scope", async () => {
    const { commands, scopeId } = await active();
    const bob = fakePeople[1];
    await unwrap(commands.activateAccountScope(bob?.accountIdHex ?? ""));
    const closed = { status: "error", error: { code: "scopeClosed" } };
    expect(await commands.startCall(scopeId, DIRECT, false)).toMatchObject(closed);
    expect(await commands.acceptCall(scopeId, "c")).toMatchObject(closed);
    expect(await commands.declineCall(scopeId, "c")).toMatchObject(closed);
    expect(await commands.endCall(scopeId, "c")).toMatchObject(closed);
    expect(await commands.openCallChanges(scopeId, "channel-1")).toMatchObject(closed);
  });
});

describe("the real call commands", () => {
  it("send what Rust takes", async () => {
    const calls: [string, unknown][] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return null;
    });
    const { commands } = createTauriBackend();
    await commands.callsAvailable();
    await commands.startCall("1", DIRECT, true);
    await commands.acceptCall("1", "c");
    await commands.declineCall("1", "c");
    await commands.endCall("1", "c");
    await commands.sendCallSignal("1", "c", { type: "candidates", candidates: [{ mid: "0", mline: 0, candidate: "x" }] });
    expect(calls).toEqual([
      ["calls_available", {}],
      ["start_call", { scopeId: "1", groupIdHex: DIRECT, video: true }],
      ["accept_call", { scopeId: "1", callId: "c" }],
      ["decline_call", { scopeId: "1", callId: "c" }],
      ["end_call", { scopeId: "1", callId: "c" }],
      [
        "send_call_signal",
        { scopeId: "1", callId: "c", signal: { type: "candidates", candidates: [{ mid: "0", mline: 0, candidate: "x" }] } },
      ],
    ]);
  });
});

describe("a refused call", () => {
  it.each([
    ["busy", "You’re already in a call."],
    ["notFound", "This call has ended."],
    ["wrongState", "The call can’t do that right now."],
    ["notOneToOne", "Calls are between two people for now."],
    ["noMicrophone", "Calls need the microphone. Allow it in the phone’s settings, then try again."],
  ] as const)("%s says so", (problem, text) => {
    expect(userFacingError({ code: "Call", problem })).toBe(text);
  });
});
