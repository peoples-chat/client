// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of src-tauri/src/calls/machine.rs (docs/calls.md), translated from Pika's call_control.rs. White
// Noise has no calls. Nobody answers in the fake on their own: a call rings until it is hung up or 30 seconds have passed.
// A test, or the browser build's `/?call=` (fromUrl.ts), plays the other person through `FakeCallControl`: an incoming
// call, an outgoing one that is answered, and one whose connection fails. The media engine is the back end's
// (src-tauri/src/calls/media.rs): the fake plays it too, and says in each call's `media` that a call that was taken has
// connected or failed.
import type { Call, CallLine, CallList, CallProblem, CallSignal, ChannelId, MediaState } from "../../backend";
import type { FakeChat } from "../chats";
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import type { FakeConversationState } from "../conversations";
import { scopedCommands } from "../scoped";
import type { FakeSubscriptionState } from "../subscriptions";

/** As `RING_TIMEOUT_MS` in src-tauri/src/calls/machine.rs: Pika's offer timeout. */
export const RING_TIMEOUT_MS = 30_000;
/** How long the other person of a played call takes to answer. */
export const FAKE_ANSWER_MS = 2_000;
/** How long the fake's media takes to connect a call that is connecting, or to find that it cannot. */
export const FAKE_CONNECT_MS = 1_000;

/**
 * - `incoming`: the other person of the first direct chat calls; it rings until answered, declined or 30 s are up.
 * - `answered`: a voice call to that person, who answers after 2 s; it connects 1 s later.
 * - `failed`: the same call, whose connection fails 1 s after the answer.
 */
export const fakeCallScenarios = ["incoming", "answered", "failed"] as const;
export type FakeCallScenario = (typeof fakeCallScenarios)[number];

/** What a test does as the other person of the active account's calls. */
export interface FakeCallControl {
  /**
   * The other person of a direct chat (the first one when none is named) calls the active account. Answers the call's
   * id, or `null` when nothing rings: no account is open, or it is in another call (the caller hears `busy`).
   */
  ring(options?: { groupIdHex?: string; video?: boolean }): string | null;
  /** The other person takes the outgoing call: `call.accept`. */
  answer(callId: string): void;
  /** The other person refuses the outgoing call: `call.reject` with `declined` or `busy`. */
  reject(callId: string, reason?: "declined" | "busy"): void;
  /** The other person hangs up, or stops ringing: `call.end {user_hangup}`. */
  hangUp(callId: string): void;
  /** The connection of the call will fail, or has failed when it is connecting. */
  failMedia(callId: string): void;
  /** Plays a scenario now, or once an account follows its calls when none does yet. Answers the call's id when known. */
  play(scenario: FakeCallScenario): string | null;
  /** Whether the microphone of the call is off (`setCallMuted`). */
  isMuted(callId: string): boolean;
  /** Whether the build has a media engine (`callsAvailable`); yes at first. Without one the app offers no calls (#997). */
  setAvailable(available: boolean): void;
  /** The active account's live call, as a test that pressed a call button finds it. */
  liveCallId(): string | null;
}

interface Entry {
  call: Call;
  sentDescription: boolean;
  candidateMessages: number;
  mediaFails: boolean;
  muted: boolean;
  /** When it was taken: `call.accept`. */
  answeredAtMs: number | null;
}

const live = (call: Call) => call.state.type !== "ended";

export type FakeCallState = ReturnType<typeof createFakeCalls>;

export function createFakeCalls(
  subscriptions: FakeSubscriptionState,
  conversations: FakeConversationState,
  seedChats: (accountIdHex: string) => FakeChat[],
) {
  const byAccount = new Map<string, Entry[]>();
  const followers = new Map<string, string>();
  let waiting: FakeCallScenario | null = null;
  let available = true;

  const entriesOf = (accountIdHex: string) => {
    let entries = byAccount.get(accountIdHex);
    if (!entries) byAccount.set(accountIdHex, (entries = []));
    return entries;
  };
  const listOf = (accountIdHex: string): CallList => ({ calls: entriesOf(accountIdHex).map(({ call }) => call) });
  const changed = (accountIdHex: string) => {
    for (const [subId, account] of followers) {
      if (account === accountIdHex) subscriptions.sendUpdate(subId, { latest: () => listOf(accountIdHex) });
    }
  };
  const busy = (accountIdHex: string) => entriesOf(accountIdHex).some(({ call }) => live(call));
  const end = (accountIdHex: string, entry: Entry, reason: string) => {
    entry.call = { ...entry.call, state: { type: "ended", reason } };
    changed(accountIdHex);
    writeLine(accountIdHex, entry, reason);
  };

  /** As the back end's window (src-tauri/src/calls/line.rs): a call that is over leaves one line in its chat. */
  const writeLine = (accountIdHex: string, { call, answeredAtMs }: Entry, reason: string) => {
    const { groupIdHex, peerAccountIdHex, direction, video, callId } = call;
    if (subscriptions.active()?.accountIdHex !== accountIdHex || !conversations.of(accountIdHex, groupIdHex)) return;
    const line: CallLine = {
      callId,
      caller: direction === "outgoing" ? accountIdHex : peerAccountIdHex,
      video,
      outcome: answeredAtMs !== null ? "answered" : reason === "declined" ? "declined" : "missed",
      durationSecs: answeredAtMs === null ? null : Math.round((Date.now() - answeredAtMs) / 1000),
    };
    const type = reason === "declined" || reason === "busy" ? "call.reject" : "call.end";
    const plaintext = JSON.stringify({ v: 1, ns: "pika.call", type, call_id: callId, ts_ms: Date.now(), body: { reason } });
    conversations.receiveEvent(groupIdHex, { timeline: { kind: 10, plaintext }, call: line });
  };
  /** The call of the active account, while it is live. */
  const liveEntry = (callId: string) => {
    const accountIdHex = subscriptions.active()?.accountIdHex;
    if (accountIdHex === undefined) return undefined;
    const entry = entriesOf(accountIdHex).find(({ call }) => call.callId === callId && live(call));
    return entry && { accountIdHex, entry };
  };

  /** Rings for 30 seconds, then ends with `timeout` on this side as on the other. */
  const ringOut = (accountIdHex: string, entry: Entry) => {
    setTimeout(() => {
      if (entry.call.state.type === "offering" || entry.call.state.type === "ringing") end(accountIdHex, entry, "timeout");
    }, RING_TIMEOUT_MS);
  };

  /** As `Machine::set_media`: only a call that was taken and is not over says how its media went. */
  const setMedia = (accountIdHex: string, entry: Entry, media: MediaState) => {
    if (entry.call.state.type !== "connecting" || entry.call.media === media) return;
    entry.call = { ...entry.call, media };
    changed(accountIdHex);
  };

  /** The fake's engine connects a call that was taken after a moment, or finds that it cannot. */
  const connect = (accountIdHex: string, entry: Entry) => {
    entry.call = { ...entry.call, state: { type: "connecting" } };
    entry.answeredAtMs = Date.now();
    changed(accountIdHex);
    setTimeout(() => setMedia(accountIdHex, entry, entry.mediaFails ? "failed" : "connected"), FAKE_CONNECT_MS);
  };

  const add = (accountIdHex: string, call: Call) => {
    const entry: Entry = {
      call,
      sentDescription: false,
      candidateMessages: 0,
      mediaFails: false,
      muted: false,
      answeredAtMs: null,
    };
    entriesOf(accountIdHex).push(entry);
    changed(accountIdHex);
    ringOut(accountIdHex, entry);
    return entry;
  };

  const newCall = (groupIdHex: string, peerAccountIdHex: string, direction: Call["direction"], video: boolean): Call => ({
    callId: crypto.randomUUID(),
    groupIdHex,
    peerAccountIdHex,
    direction,
    video,
    state: { type: direction === "outgoing" ? "offering" : "ringing" },
    invitedAtMs: Date.now(),
    remote: { sdp: null, candidates: [] },
    media: "waiting",
  });

  /** The first of the account's chats between two people. */
  const firstDirect = (accountIdHex: string) => {
    for (const { row } of seedChats(accountIdHex)) {
      const peer = conversations.of(accountIdHex, row.groupIdHex)?.presentation.peerId;
      if (peer) return { groupIdHex: row.groupIdHex, peer };
    }
    return undefined;
  };

  const control: FakeCallControl = {
    ring({ groupIdHex, video = false } = {}) {
      const accountIdHex = subscriptions.active()?.accountIdHex;
      if (accountIdHex === undefined || busy(accountIdHex)) return null;
      const group = groupIdHex ?? firstDirect(accountIdHex)?.groupIdHex;
      const peer = group === undefined ? undefined : conversations.of(accountIdHex, group)?.presentation.peerId;
      // An invite in a larger group rings nowhere, as Pika's `unsupported_group`.
      if (group === undefined || !peer) return null;
      return add(accountIdHex, newCall(group, peer, "incoming", video)).call.callId;
    },
    answer(callId) {
      const found = liveEntry(callId);
      if (found?.entry.call.state.type === "offering") connect(found.accountIdHex, found.entry);
    },
    reject(callId, reason = "declined") {
      const found = liveEntry(callId);
      if (found?.entry.call.state.type === "offering") end(found.accountIdHex, found.entry, reason);
    },
    hangUp(callId) {
      const found = liveEntry(callId);
      if (found) end(found.accountIdHex, found.entry, "user_hangup");
    },
    failMedia(callId) {
      const found = liveEntry(callId);
      if (!found) return;
      found.entry.mediaFails = true;
      if (found.entry.call.state.type === "connecting") setMedia(found.accountIdHex, found.entry, "failed");
    },
    play(scenario) {
      const accountIdHex = subscriptions.active()?.accountIdHex;
      if (accountIdHex === undefined) {
        waiting = scenario;
        return null;
      }
      if (scenario === "incoming") return control.ring();
      const direct = firstDirect(accountIdHex);
      if (!direct || busy(accountIdHex)) return null;
      const entry = add(accountIdHex, newCall(direct.groupIdHex, direct.peer, "outgoing", false));
      entry.mediaFails = scenario === "failed";
      setTimeout(() => control.answer(entry.call.callId), FAKE_ANSWER_MS);
      return entry.call.callId;
    },
    isMuted(callId) {
      return [...byAccount.values()].some((entries) => entries.some((entry) => entry.call.callId === callId && entry.muted));
    },
    setAvailable(on) {
      available = on;
    },
    liveCallId() {
      const accountIdHex = subscriptions.active()?.accountIdHex;
      if (accountIdHex === undefined) return null;
      return entriesOf(accountIdHex).find(({ call }) => live(call))?.call.callId ?? null;
    },
  };

  return {
    control,
    entriesOf,
    listOf,
    changed,
    busy,
    end,
    add,
    connect,
    newCall,
    available: () => available,
    follow(subId: string, accountIdHex: string) {
      followers.set(subId, accountIdHex);
      if (waiting === null) return;
      const scenario = waiting;
      waiting = null;
      // After the snapshot, as an update, as a call that starts while the app is open.
      setTimeout(() => control.play(scenario), 0);
    },
  };
}

const refuse = (problem: CallProblem) => fail({ code: "Call", problem });

export const calls = ((context: FakeContext) => {
  const { subscriptions } = context;
  const { inScope, inChat } = scopedCommands(context);
  const fake = context.calling;

  const liveCall = (accountIdHex: string, callId: string) =>
    fake.entriesOf(accountIdHex).find(({ call }) => call.callId === callId && live(call));

  return {
    async callsAvailable() {
      return fake.available();
    },

    async startCall(scopeId: string, groupIdHex: string, video: boolean) {
      return inChat<Call>(scopeId, groupIdHex, true, (accountIdHex, group, known) => {
        if (!known) return fail({ code: "UnknownGroup", groupIdHex: group });
        const peer = known.presentation.peerId;
        if (!peer) return refuse("notOneToOne");
        if (fake.busy(accountIdHex)) return refuse("busy");
        return ok(fake.add(accountIdHex, fake.newCall(group, peer, "outgoing", video)).call);
      });
    },

    async acceptCall(scopeId: string, callId: string) {
      return inScope<null>(scopeId, true, (accountIdHex) => {
        const entry = liveCall(accountIdHex, callId);
        if (!entry) return refuse("notFound");
        if (entry.call.state.type !== "ringing") return refuse("wrongState");
        fake.connect(accountIdHex, entry);
        return ok(null);
      });
    },

    async declineCall(scopeId: string, callId: string) {
      return inScope<null>(scopeId, true, (accountIdHex) => {
        const entry = liveCall(accountIdHex, callId);
        if (!entry) return refuse("notFound");
        if (entry.call.state.type !== "ringing") return refuse("wrongState");
        fake.end(accountIdHex, entry, "declined");
        return ok(null);
      });
    },

    async endCall(scopeId: string, callId: string) {
      return inScope<null>(scopeId, true, (accountIdHex) => {
        const entry = liveCall(accountIdHex, callId);
        if (!entry) return refuse("notFound");
        fake.end(accountIdHex, entry, "user_hangup");
        return ok(null);
      });
    },

    async sendCallSignal(scopeId: string, callId: string, signal: CallSignal) {
      return inScope<null>(scopeId, true, (accountIdHex) => {
        const entry = liveCall(accountIdHex, callId);
        if (!entry) return refuse("notFound");
        if (entry.call.state.type !== "connecting") return refuse("wrongState");
        const outgoing = entry.call.direction === "outgoing";
        if (signal.type === "offer" && outgoing && !entry.sentDescription) entry.sentDescription = true;
        else if (signal.type === "answer" && !outgoing && !entry.sentDescription) entry.sentDescription = true;
        else if (signal.type === "candidates" && entry.sentDescription && entry.candidateMessages < 1) entry.candidateMessages += 1;
        else return refuse("wrongState");
        return ok(null);
      });
    },

    async setCallMuted(scopeId: string, callId: string, muted: boolean) {
      return inScope<null>(scopeId, true, (accountIdHex) => {
        const entry = liveCall(accountIdHex, callId);
        if (!entry) return refuse("notFound");
        entry.muted = muted;
        return ok(null);
      });
    },

    async openCallChanges(scopeId: string, channel: ChannelId) {
      const accountIdHex = subscriptions.accountOf(scopeId);
      const snapshot = accountIdHex === undefined ? { calls: [] } : fake.listOf(accountIdHex);
      // As `CallChanges::IN_FLIGHT`: one at a time, the latest list.
      const opened = subscriptions.openSubscription(scopeId, channel, snapshot, 1);
      if (opened.status === "ok" && accountIdHex !== undefined) fake.follow(opened.data.subId, accountIdHex);
      return opened;
    },
  };
}) satisfies FakeArea;
