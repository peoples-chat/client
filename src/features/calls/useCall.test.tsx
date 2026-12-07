// SPDX-License-Identifier: AGPL-3.0-only
// The machine over the fake back end: the three calls it plays (an incoming one, an answered one and a failed one), and
// the user's actions.
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BackendProvider } from "../../backend/context";
import type { CallAudio } from "../../backend/backend";
import { createFakeBackend, FAKE_ANSWER_MS, FAKE_CONNECT_MS, type FakeBackend, fakePeople, fakePhone } from "../../backend/fake";
import { RING_TIMEOUT_MS } from "../../backend/fake/areas/calls";
import { MEDIA_FAILED } from "./machine";
import { useCall } from "./useCall";

/** The fake's second chat is the direct chat with Ana; its first is a group. */
const DIRECT = (2).toString(16).padStart(32, "0");
const GROUP = (1).toString(16).padStart(32, "0");

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const settle = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

async function scope(backend: FakeBackend, account = fakePeople[0]) {
  const opened = await backend.commands.activateAccountScope(account?.accountIdHex ?? "");
  if (opened.status !== "ok") throw new Error("no scope");
  return opened.data.scopeId;
}

function render(backend: FakeBackend, scopeId: string | null) {
  const wrapper = ({ children }: { children: ReactNode }) => <BackendProvider backend={backend}>{children}</BackendProvider>;
  return renderHook(({ scopeId: of }: { scopeId: string | null }) => useCall(of), { wrapper, initialProps: { scopeId } });
}

describe("an incoming call", () => {
  it("rings, is taken and connects", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId);
    await settle();
    expect(result.current.machine.phase).toBe("idle");

    let callId: string | null = null;
    act(() => void (callId = backend.calling.ring()));
    await settle();
    expect(result.current.machine).toMatchObject({
      phase: "ringingIn",
      call: { callId, groupIdHex: DIRECT, peerAccountIdHex: fakePeople[1]?.accountIdHex, direction: "incoming", video: false },
    });

    await act(() => result.current.accept());
    expect(backend.calls("acceptCall")).toEqual([[scopeId, callId]]);
    await settle();
    expect(result.current.machine.phase).toBe("connecting");
    await settle(FAKE_CONNECT_MS);
    expect(result.current.machine).toMatchObject({ phase: "connected", connectedAtMs: expect.any(Number) });

    await settle(4_000);
    await act(() => result.current.end());
    await settle();
    expect(result.current.machine).toMatchObject({ phase: "ended", reason: "user_hangup" });
    expect(backend.calls("endCall")).toEqual([[scopeId, callId]]);
  });

  it("is declined", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId);
    await settle();
    act(() => void backend.calling.ring({ video: true }));
    await settle();
    expect(result.current.machine).toMatchObject({ phase: "ringingIn", call: { video: true } });
    await act(() => result.current.decline());
    await settle();
    expect(result.current.machine).toMatchObject({ phase: "declined", reason: "declined" });
    act(() => result.current.dismiss());
    expect(result.current.machine.phase).toBe("idle");
  });

  it("is missed when it rings out, or when the caller stops", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId);
    await settle();
    act(() => void backend.calling.ring());
    await settle(RING_TIMEOUT_MS);
    expect(result.current.machine).toMatchObject({ phase: "missed", reason: "timeout" });

    let second: string | null = null;
    act(() => void (second = backend.calling.ring()));
    await settle();
    expect(result.current.machine).toMatchObject({ phase: "ringingIn", call: { callId: second } });
    act(() => backend.calling.hangUp(second ?? ""));
    await settle();
    expect(result.current.machine).toMatchObject({ phase: "missed", reason: "user_hangup" });
  });

  it("plays when the address asks for it, once the account follows its calls", async () => {
    const backend = createFakeBackend();
    expect(backend.calling.play("incoming")).toBeNull();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId);
    await settle();
    expect(result.current.machine).toMatchObject({ phase: "ringingIn", call: { groupIdHex: DIRECT } });
  });
});

describe("an answered call", () => {
  it("rings out, is answered after a moment, connects, and ends when hung up", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId);
    await settle();
    act(() => void backend.calling.play("answered"));
    await settle();
    expect(result.current.machine).toMatchObject({ phase: "ringingOut", call: { direction: "outgoing", groupIdHex: DIRECT } });
    await settle(FAKE_ANSWER_MS);
    expect(result.current.machine.phase).toBe("connecting");
    await settle(FAKE_CONNECT_MS);
    expect(result.current.machine.phase).toBe("connected");

    const machine = result.current.machine;
    if (machine.phase !== "connected") throw new Error("not connected");
    act(() => backend.calling.hangUp(machine.call.callId));
    await settle();
    expect(result.current.machine).toMatchObject({ phase: "ended", reason: "user_hangup", connectedAtMs: machine.connectedAtMs });
  });

  it("starts from the user, and is declined or answered by the other person", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId);
    await settle();
    await act(() => result.current.start(DIRECT, false));
    expect(result.current.machine).toMatchObject({ phase: "ringingOut", call: { direction: "outgoing" } });
    const first = result.current.machine;
    if (first.phase === "idle") throw new Error("idle");
    act(() => backend.calling.reject(first.call.callId, "busy"));
    await settle();
    expect(result.current.machine).toMatchObject({ phase: "declined", reason: "busy" });

    await act(() => result.current.start(DIRECT, true));
    const second = result.current.machine;
    if (second.phase === "idle") throw new Error("idle");
    expect(second).toMatchObject({ phase: "ringingOut", call: { video: true } });
    act(() => backend.calling.answer(second.call.callId));
    await settle(FAKE_CONNECT_MS);
    expect(result.current.machine.phase).toBe("connected");
  });

  it("rings out unanswered, and the user can stop it", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId);
    await settle();
    await act(() => result.current.start(DIRECT, false));
    await settle(RING_TIMEOUT_MS);
    expect(result.current.machine).toMatchObject({ phase: "missed", reason: "timeout" });
    await act(() => result.current.start(DIRECT, false));
    await act(() => result.current.end());
    await settle();
    expect(result.current.machine).toMatchObject({ phase: "ended", reason: "user_hangup" });
  });
});

describe("a failed call", () => {
  it("rings out, is answered, and fails to connect; the other side is told", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId);
    await settle();
    let callId: string | null = null;
    act(() => void (callId = backend.calling.play("failed")));
    await settle(FAKE_ANSWER_MS);
    expect(result.current.machine.phase).toBe("connecting");
    await settle(FAKE_CONNECT_MS);
    expect(result.current.machine).toMatchObject({ phase: "failed", reason: MEDIA_FAILED, connectedAtMs: null });
    expect(backend.calls("endCall")).toEqual([[scopeId, callId]]);
    // The hang-up that went out does not turn the failure into an ending.
    await settle();
    expect(result.current.machine.phase).toBe("failed");
  });

  it("fails when the connection of a taken call drops", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId);
    await settle();
    let callId: string | null = null;
    act(() => void (callId = backend.calling.ring()));
    await settle();
    await act(() => result.current.accept());
    await settle();
    act(() => backend.calling.failMedia(callId ?? ""));
    await settle();
    expect(result.current.machine).toMatchObject({ phase: "failed", reason: MEDIA_FAILED });
  });

  it("says why a call could not be started, and stays idle", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId);
    await settle();
    backend.fail("startCall", { code: "Call", problem: "busy" });
    await act(() => result.current.start(DIRECT, false));
    expect(result.current.machine.phase).toBe("idle");
    expect(result.current.error).toMatchObject({ answered: { code: "Call", problem: "busy" } });
    await act(() => result.current.start(DIRECT, false));
    expect(result.current.error).toBeNull();
  });

  it("follows a group call and who is in it (#1013)", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId);
    await settle();
    await act(() => result.current.start(GROUP, true));
    expect(result.current.machine).toMatchObject({ phase: "ringingOut", call: { group: true } });
    expect(result.current.participants).toEqual([]);
    const callId = backend.calling.liveCallId() ?? "";
    const [, bo, cleo] = fakePeople;
    act(() => {
      backend.calling.join(callId, bo?.accountIdHex ?? "");
      backend.calling.join(callId, cleo?.accountIdHex ?? "");
    });
    await settle();
    expect(result.current.participants.map(({ accountIdHex }) => accountIdHex)).toEqual([bo?.accountIdHex, cleo?.accountIdHex]);
    expect(result.current.machine.phase).toBe("connecting");
    await act(() => result.current.end());
    await settle();
    // It goes on without this account: the screen is done with it, and the banner offers it (CallBanner.tsx).
    expect(result.current.machine).toMatchObject({ phase: "ended", reason: "user_hangup" });
  });

  it("rings a group call again from Add people, under the same call, and says why it was refused (#1067)", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId);
    await settle();
    await act(() => result.current.start(GROUP, true));
    const callId = backend.calling.liveCallId() ?? "";
    const [, bo, cleo, dani] = fakePeople;
    act(() => backend.calling.join(callId, bo?.accountIdHex ?? ""));
    await settle();
    expect(await act(() => result.current.ringAgain())).toBeNull();
    expect(backend.calling.rungAgain(callId)).toBe(1);
    expect(backend.calls("ringAgain")).toEqual([[scopeId, callId]]);
    // Everyone in the group is in the call: there is nobody to ring, and the call screen shows no error for it.
    act(() => {
      backend.calling.join(callId, cleo?.accountIdHex ?? "");
      backend.calling.join(callId, dani?.accountIdHex ?? "");
    });
    await settle();
    expect(await act(() => result.current.ringAgain())).toMatchObject({ answered: { code: "Call", problem: "full" } });
    expect(result.current.error).toBeNull();
    expect(backend.calling.rungAgain(callId)).toBe(1);
  });

  it("does not ring a call of two again", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId);
    await settle();
    await act(() => result.current.start(DIRECT, false));
    expect(await act(() => result.current.ringAgain())).toMatchObject({ answered: { code: "Call", problem: "wrongState" } });
  });

  it("says why an action was refused", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId);
    await settle();
    act(() => void backend.calling.ring());
    await settle();
    backend.fail("acceptCall", { code: "Call", problem: "notFound" });
    await act(() => result.current.accept());
    expect(result.current.error).toMatchObject({ answered: { code: "Call", problem: "notFound" } });
    expect(result.current.machine.phase).toBe("ringingIn");
  });
});

describe("the account", () => {
  it("is idle without a scope, and another account's call is not shown", async () => {
    const backend = createFakeBackend();
    const { result, rerender } = render(backend, null);
    await settle();
    expect(result.current.machine.phase).toBe("idle");
    await act(() => result.current.start(DIRECT, false));
    expect(backend.calls("startCall")).toEqual([]);

    const scopeId = await scope(backend);
    rerender({ scopeId });
    await settle();
    act(() => void backend.calling.ring());
    await settle();
    expect(result.current.machine.phase).toBe("ringingIn");
    const other = await scope(backend, fakePeople[1]);
    rerender({ scopeId: other });
    expect(result.current.machine.phase).toBe("idle");
  });

  it("follows the media the back end reports, also in the first list it gets", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    act(() => void backend.calling.play("answered"));
    await settle(FAKE_ANSWER_MS + FAKE_CONNECT_MS);
    // The screen opens on a call that is already up: the timer runs from now.
    const { result } = render(backend, scopeId);
    await settle();
    expect(result.current.machine).toMatchObject({ phase: "connected", connectedAtMs: expect.any(Number) });
  });
});

describe("mute", () => {
  it("turns the microphone of the call off and on in the back end", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId);
    await settle();
    act(() => void backend.calling.play("answered"));
    await settle(FAKE_ANSWER_MS + FAKE_CONNECT_MS);
    const machine = result.current.machine;
    if (machine.phase !== "connected") throw new Error("not connected");
    await act(() => result.current.setMuted(true));
    expect(backend.calls("setCallMuted")).toEqual([[scopeId, machine.call.callId, true]]);
    expect(backend.calling.isMuted(machine.call.callId)).toBe(true);
    await act(() => result.current.setMuted(false));
    expect(backend.calling.isMuted(machine.call.callId)).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("does nothing once the call is over", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId);
    await settle();
    await act(() => result.current.start(DIRECT, false));
    await act(() => result.current.end());
    await settle();
    await act(() => result.current.setMuted(true));
    expect(backend.calls("setCallMuted")).toEqual([]);
  });
});

describe("speaker (the phone's call plugin, #1000)", () => {
  async function connected(backend: FakeBackend) {
    const scopeId = await scope(backend);
    const rendered = render(backend, scopeId);
    await settle();
    act(() => void backend.calling.play("answered"));
    await settle(FAKE_ANSWER_MS + FAKE_CONNECT_MS);
    const machine = rendered.result.current.machine;
    if (machine.phase !== "connected") throw new Error("not connected");
    return { scopeId, callId: machine.call.callId, result: rendered.result };
  }

  async function hear(backend: FakeBackend) {
    const heard: CallAudio[] = [];
    await backend.listen("callAudioChanged", ({ audio }) => heard.push(audio));
    return heard;
  }

  it("moves a phone's sound to the loudspeaker and back, and the plugin says where it went", async () => {
    const backend = createFakeBackend({}, { phone: fakePhone() });
    const heard = await hear(backend);
    const { scopeId, callId, result } = await connected(backend);
    await act(() => result.current.setSpeaker(true));
    expect(backend.calls("setCallSpeaker")).toEqual([[scopeId, callId, true]]);
    expect(backend.calling.routeOf(callId)).toBe("speaker");
    await settle();
    expect(heard).toEqual([{ callId, route: "speaker", muted: false }]);
    await act(() => result.current.setSpeaker(false));
    await settle();
    expect(backend.calling.routeOf(callId)).toBe("earpiece");
    expect(heard.at(-1)).toEqual({ callId, route: "earpiece", muted: false });
    expect(result.current.error).toBeNull();
  });

  it("changes nothing on a computer, whose sound goes where its settings say", async () => {
    const backend = createFakeBackend();
    const heard = await hear(backend);
    const { callId, result } = await connected(backend);
    await act(() => result.current.setSpeaker(true));
    await settle();
    expect(backend.calling.routeOf(callId)).toBe("earpiece");
    expect(heard).toEqual([]);
    expect(result.current.error).toBeNull();
  });

  it("hears where the system's call screen or a headset put the sound, and its Mute", async () => {
    const backend = createFakeBackend({}, { phone: fakePhone({ system: "android", biometry: "none" }) });
    const heard = await hear(backend);
    const { callId } = await connected(backend);
    act(() => backend.calling.system(callId, { route: "bluetooth" }));
    await settle();
    act(() => backend.calling.system(callId, { muted: true }));
    await settle();
    expect(heard).toEqual([
      { callId, route: "bluetooth", muted: false },
      { callId, route: "bluetooth", muted: true },
    ]);
    expect(backend.calling.isMuted(callId)).toBe(true);
  });

  it("does nothing once the call is over", async () => {
    const backend = createFakeBackend({}, { phone: fakePhone() });
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId);
    await settle();
    await act(() => result.current.start(DIRECT, false));
    await act(() => result.current.end());
    await settle();
    await act(() => result.current.setSpeaker(true));
    expect(backend.calls("setCallSpeaker")).toEqual([]);
  });
});
