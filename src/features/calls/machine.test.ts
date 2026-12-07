// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { Call, CallState } from "../../backend/backend";
import {
  actionsOf,
  type CallEvent,
  type CallMachine,
  durationMs,
  formatDuration,
  idle,
  MEDIA_FAILED,
  reduce,
  terminalPhaseOf,
} from "./machine";

const GROUP = "02".padStart(32, "0");

const call = (state: CallState, overrides: Partial<Call> = {}): Call => ({
  callId: "a",
  groupIdHex: GROUP,
  peerAccountIdHex: "b".repeat(64),
  direction: "outgoing",
  video: false,
  state,
  invitedAtMs: 1_000,
  group: false,
  participants: [],
  media: "waiting",
  ...overrides,
});
const incoming = (state: CallState, overrides: Partial<Call> = {}) => call(state, { direction: "incoming", ...overrides });
const list = (atMs: number, ...calls: Call[]): CallEvent => ({ type: "calls", calls, atMs });
const run = (...events: CallEvent[]) => events.reduce(reduce, idle);
const info = {
  callId: "a",
  groupIdHex: GROUP,
  peerAccountIdHex: "b".repeat(64),
  video: false,
  invitedAtMs: 1_000,
  group: false,
};

describe("group calls (#1013)", () => {
  const groupCall = (state: CallState, overrides: Partial<Call> = {}) => call(state, { group: true, ...overrides });

  it("show the group's buttons: camera, Mute, Speaker and Leave call", () => {
    const shown = run({ type: "started", call: groupCall({ type: "offering" }), atMs: 1_000 });
    expect(shown.phase === "ringingOut" && shown.call.group).toBe(true);
    expect(actionsOf(shown)).toEqual(["minimise", "addPeople", "camera", "mute", "speaker", "end"]);
  });

  it("offer Share screen between Mute and Speaker once taken (2.1.5, #1068)", () => {
    const taken = run(list(1_000, groupCall({ type: "connecting" })));
    expect(actionsOf(taken)).toEqual(["minimise", "addPeople", "camera", "mute", "screen", "speaker", "end"]);
  });

  it("are over for the screen once they go on without this account, by why", () => {
    const ringing = run(list(1_000, groupCall({ type: "ringing" }, { direction: "incoming" })));
    expect(ringing.phase).toBe("ringingIn");
    const rangOut = reduce(ringing, list(31_000, groupCall({ type: "joinable", reason: "timeout" }, { direction: "incoming" })));
    expect(rangOut).toMatchObject({ phase: "missed", reason: "timeout" });
    const left = run(
      list(1_000, groupCall({ type: "connecting" })),
      list(9_000, groupCall({ type: "joinable", reason: "user_hangup" })),
    );
    expect(left).toMatchObject({ phase: "ended", reason: "user_hangup" });
  });

  it("do not take the screen while they go on without this account, and do once it joins", () => {
    const joinable = groupCall({ type: "joinable", reason: "declined" }, { direction: "incoming" });
    expect(run(list(1_000, joinable))).toEqual(idle);
    const joined = run(list(1_000, joinable), list(2_000, { ...joinable, state: { type: "connecting" } }));
    expect(joined.phase).toBe("connecting");
  });

  it("say why this account is out of one: the call is full, or it was removed from the group", () => {
    expect(terminalPhaseOf("full", "incoming", true)).toBe("failed");
    expect(terminalPhaseOf("removed", "incoming", true)).toBe("ended");
  });
});

describe("the call machine", () => {
  it("is idle without a live call", () => {
    expect(run()).toEqual({ phase: "idle" });
    expect(run(list(1), list(2, call({ type: "ended", reason: "timeout" })))).toEqual({ phase: "idle" });
  });

  it("rings out, connects and is connected when the media says so, then ends on a hang-up", () => {
    const ringing = run({ type: "started", call: call({ type: "offering" }), atMs: 1_000 });
    expect(ringing).toEqual({ phase: "ringingOut", call: { ...info, direction: "outgoing" } });
    const connecting = reduce(ringing, list(3_000, call({ type: "connecting" })));
    expect(connecting.phase).toBe("connecting");
    const connected = reduce(connecting, { type: "media", callId: "a", status: "connected", atMs: 4_000 });
    expect(connected).toEqual({ phase: "connected", call: { ...info, direction: "outgoing" }, connectedAtMs: 4_000 });
    // A later list still says connecting: the back end has no `connected`.
    expect(reduce(connected, list(5_000, call({ type: "connecting" })))).toBe(connected);
    const ended = reduce(connected, list(70_000, call({ type: "ended", reason: "user_hangup" })));
    expect(ended).toEqual({
      phase: "ended",
      call: { ...info, direction: "outgoing" },
      reason: "user_hangup",
      connectedAtMs: 4_000,
      endedAtMs: 70_000,
    });
    expect(durationMs(ended, 99_999)).toBe(66_000);
  });

  it("rings in, and is taken", () => {
    const ringing = run(list(1_000, incoming({ type: "ringing" })));
    expect(ringing).toEqual({ phase: "ringingIn", call: { ...info, direction: "incoming" } });
    expect(reduce(ringing, list(2_000, incoming({ type: "connecting" }))).phase).toBe("connecting");
  });

  it("is connected when the media is up before the list says the call was taken", () => {
    const ringing = run(list(1_000, call({ type: "offering" })));
    expect(reduce(ringing, { type: "media", callId: "a", status: "connected", atMs: 2_000 }).phase).toBe("connected");
  });

  it.each([
    ["an incoming call rings out", incoming({ type: "ringing" }), "timeout", "missed"],
    ["the caller stops before it is taken", incoming({ type: "ringing" }), "user_hangup", "missed"],
    ["an outgoing call rings out", call({ type: "offering" }), "timeout", "missed"],
    ["the user stops ringing out", call({ type: "offering" }), "user_hangup", "ended"],
    ["the other person declines", call({ type: "offering" }), "declined", "declined"],
    ["the other person is busy", call({ type: "offering" }), "busy", "declined"],
    ["the user declines", incoming({ type: "ringing" }), "declined", "declined"],
    ["another of the account's devices declines", incoming({ type: "ringing" }), "declined_elsewhere", "declined"],
    ["another of the account's devices takes it", incoming({ type: "ringing" }), "answered_elsewhere", "ended"],
    ["the invite could not be sent", call({ type: "offering" }), "publish_failed", "failed"],
    ["the chat is not for calls", call({ type: "offering" }), "unsupported_group", "failed"],
    ["a reason this app does not know", call({ type: "offering" }), "something_new", "failed"],
    ["a taken call is hung up", incoming({ type: "connecting" }), "user_hangup", "ended"],
  ] as const)("is %s: %s → %s", (_, live, reason, phase) => {
    const shown = run(list(1_000, live));
    const over = reduce(shown, list(2_000, { ...live, state: { type: "ended", reason } }));
    expect(over).toMatchObject({ phase, reason, connectedAtMs: null, endedAtMs: 2_000 });
    expect(durationMs(over, 5_000)).toBeNull();
  });

  it("names the phases of the reasons", () => {
    expect(terminalPhaseOf("user_hangup", "incoming", true)).toBe("ended");
    expect(terminalPhaseOf("user_hangup", "incoming", false)).toBe("missed");
    expect(terminalPhaseOf(MEDIA_FAILED, "outgoing", true)).toBe("failed");
  });

  it("fails when the connection cannot be made, and keeps that when the hang-up that follows is listed", () => {
    const connecting = run(list(1_000, call({ type: "connecting" })));
    const failed = reduce(connecting, { type: "media", callId: "a", status: "failed", atMs: 2_000 });
    expect(failed).toMatchObject({ phase: "failed", reason: MEDIA_FAILED, endedAtMs: 2_000 });
    expect(reduce(failed, list(3_000, call({ type: "ended", reason: "user_hangup" })))).toBe(failed);
  });

  it("follows a started call whose list says only that it ended", () => {
    const failed = run({ type: "started", call: call({ type: "ended", reason: "publish_failed" }), atMs: 1_000 });
    expect(failed).toMatchObject({ phase: "failed", reason: "publish_failed", call: { direction: "outgoing" } });
    expect(run({ type: "started", call: incoming({ type: "ended", reason: "timeout" }), atMs: 1 })).toMatchObject({
      phase: "missed",
    });
  });

  it("is not moved back by a list older than the answer to startCall", () => {
    const ringing = run({ type: "started", call: call({ type: "offering" }), atMs: 1_000 });
    expect(reduce(ringing, list(1_001))).toBe(ringing);
  });

  it("ignores media and other calls that are not its own", () => {
    const ringing = run(list(1_000, call({ type: "offering" })));
    expect(reduce(ringing, { type: "media", callId: "z", status: "connected", atMs: 2 })).toBe(ringing);
    expect(reduce(idle, { type: "media", callId: "a", status: "failed", atMs: 2 })).toBe(idle);
    const other = call({ type: "offering" }, { callId: "z" });
    expect(reduce(ringing, { type: "started", call: other, atMs: 3 })).toBe(ringing);
    const over = reduce(ringing, list(4, call({ type: "ended", reason: "timeout" })));
    expect(reduce(over, { type: "media", callId: "a", status: "connected", atMs: 5 })).toBe(over);
  });

  it("follows the other person's call when its own gives way in glare", () => {
    const ringing = run(list(1_000, call({ type: "offering" })));
    const theirs = incoming({ type: "connecting" }, { callId: "0" });
    const taken = reduce(ringing, list(2_000, call({ type: "ended", reason: "glare" }), theirs));
    expect(taken).toEqual({ phase: "connecting", call: { ...info, callId: "0", direction: "incoming" } });
  });

  it("shows a new call in place of one that is over, and is idle when that is dismissed", () => {
    const missed = run(list(1_000, incoming({ type: "ended", reason: "timeout" })), list(1_000, incoming({ type: "ringing" })));
    expect(missed.phase).toBe("ringingIn");
    const over = reduce(missed, list(2_000, incoming({ type: "ended", reason: "timeout" })));
    expect(over.phase).toBe("missed");
    const next = reduce(over, list(3_000, incoming({ type: "ended", reason: "timeout" }), incoming({ type: "ringing" }, { callId: "n" })));
    expect(next).toMatchObject({ phase: "ringingIn", call: { callId: "n" } });
    expect(reduce(over, { type: "dismissed" })).toEqual(idle);
    // The call that is over is still listed for a minute: it does not come back.
    expect(reduce(reduce(over, { type: "dismissed" }), list(4_000, incoming({ type: "ended", reason: "timeout" })))).toEqual(idle);
  });

  it("is not dismissed while live", () => {
    const ringing = run(list(1_000, incoming({ type: "ringing" })));
    expect(reduce(ringing, { type: "dismissed" })).toBe(ringing);
  });

  it("keeps one live call: a second one listed does not replace it", () => {
    const ringing = run(list(1_000, incoming({ type: "ringing" })));
    expect(reduce(ringing, list(2_000, incoming({ type: "ringing" }), call({ type: "offering" }, { callId: "z" })))).toBe(ringing);
  });
});

describe("the timer", () => {
  const connected: CallMachine = { phase: "connected", call: { ...info, direction: "outgoing" }, connectedAtMs: 10_000 };

  it("runs from when the call connected", () => {
    expect(durationMs(connected, 262_000)).toBe(252_000);
    expect(durationMs(connected, 9_000)).toBe(0);
    expect(durationMs(idle, 1)).toBeNull();
    expect(durationMs(run(list(1, call({ type: "connecting" }))), 5)).toBeNull();
  });

  it.each([
    [0, "00:00"],
    [999, "00:00"],
    [252_000, "04:12"],
    [3_599_000, "59:59"],
    [3_600_000, "1:00:00"],
    [3_852_000, "1:04:12"],
  ])("shows %i ms as %s", (ms, text) => {
    expect(formatDuration(ms)).toBe(text);
  });
});

describe("the actions of each board", () => {
  it("are Decline, Message and Accept while it rings here (1.7.2)", () => {
    expect(actionsOf(run(list(1, incoming({ type: "ringing" }))))).toEqual(["decline", "message", "accept"]);
  });

  it("are Minimise, Speaker, Turn camera on, Mute and End call from when it is placed or taken (1.7.3), with Share screen once taken (2.1.5)", () => {
    expect(actionsOf(run(list(1, call({ type: "offering" }))))).toEqual(["minimise", "speaker", "camera", "mute", "end"]);
    const board = ["minimise", "speaker", "camera", "mute", "screen", "end"];
    expect(actionsOf(run(list(1, call({ type: "connecting" }))))).toEqual(board);
    expect(actionsOf(run(list(1, call({ type: "connecting" })), { type: "media", callId: "a", status: "connected", atMs: 2 }))).toEqual(
      board,
    );
  });

  it("are none while idle or once it is over", () => {
    expect(actionsOf(idle)).toEqual([]);
    expect(actionsOf(run(list(1, call({ type: "offering" })), list(2, call({ type: "ended", reason: "busy" }))))).toEqual([]);
  });
});
