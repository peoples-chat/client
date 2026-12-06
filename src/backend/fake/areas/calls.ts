// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of src-tauri/src/calls/machine.rs (docs/calls.md), translated from Pika's call_control.rs. White
// Noise has no calls. Nobody answers in the fake on their own: a call rings until it is hung up or 30 seconds have passed.
// A test, or the browser build's `/?call=` (fromUrl.ts), plays the other person through `FakeCallControl`: an incoming
// call, an outgoing one that is answered, and one whose connection fails. The media engine is the back end's
// (src-tauri/src/calls/media.rs): the fake plays it too, and says in each call's `media` that a call that was taken has
// connected or failed.
import type {
  AudioRoute,
  Call,
  CallLine,
  CallList,
  CallLogEntry,
  CallLogOutcome,
  CallLogPage,
  CallLogQuery,
  CallPicture,
  CallProblem,
  CallSignal,
  ChannelId,
  MediaState,
  ScreenShare,
  ScreenSource,
} from "../../backend";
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
 * - `video`: a video call to that person, answered as `answered`; their camera is on once it connects.
 * - `incoming-video`: the other person calls with video; their camera is on once the call is taken and connects.
 */
export const fakeCallScenarios = ["incoming", "answered", "failed", "video", "incoming-video"] as const;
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
  /** Whether the microphone of the call is off (`setCallMuted`, or Mute on the phone's call screen). */
  isMuted(callId: string): boolean;
  /** Where the sound of the call goes (`setCallSpeaker`, or the phone's own call screen and headsets). */
  routeOf(callId: string): AudioRoute | null;
  /**
   * The phone's own call screen, or a headset, moves the sound or turns the microphone off or on: the call plugin says
   * so with `callAudioChanged` (src-tauri/src/plugins/call.rs). Phones only; nothing happens on a computer.
   */
  system(callId: string, change: { route?: AudioRoute; muted?: boolean }): void;
  /** The other person turns their camera on (15 pictures a second go while the call is connected) or off. */
  peerCamera(callId: string, on: boolean): void;
  /** Whether this account's camera is on in the call (`setCallCamera`). */
  isCameraOn(callId: string): boolean;
  /** How many of this account's pictures (`sendCallPicture`) reached the other person: those while connected and on. */
  picturesSent(callId: string): number;
  /** Whether the build has a media engine (`callsAvailable`); yes at first. Without one the app offers no calls (#997). */
  setAvailable(available: boolean): void;
  /**
   * Sharing the screen (#1068), as src-tauri/src/calls/screen.rs: whether the device can (`screenShareAvailable`; a
   * computer can, a phone cannot), what the picker lists, and whether the system allows recording the screen.
   */
  screen(options: { available?: boolean; sources?: ScreenSource[]; access?: boolean }): void;
  /** What the active account shares of its screen, and in which call. */
  sharedScreen(): ScreenShare | null;
  /** The shared window is closed, or the screen goes away: sharing stops by itself. */
  endScreenShare(): void;
  /** The active account's live call, as a test that pressed a call button finds it. */
  liveCallId(): string | null;
  /**
   * Calls the log has from before, as signals MDK kept would make them: of the active account, or of the first account
   * that opens when none is open yet.
   */
  log(entries: CallLogEntry[]): void;
}

interface Entry {
  call: Call;
  sentDescription: boolean;
  candidateMessages: number;
  mediaFails: boolean;
  muted: boolean;
  route: AudioRoute;
  /** When it was taken: `call.accept`. The call log's length runs from here. */
  answeredAtMs: number | null;
  /** This account's camera (`setCallCamera`), and how many of its pictures reached the other person. */
  camera: boolean;
  picturesSent: number;
  /** The other person's camera, and what sends its pictures while it is on. */
  peerCamera: boolean;
  peerTimer?: ReturnType<typeof setInterval>;
}

/** As `PICTURES_PER_SECOND` in src-tauri/src/calls/mod.rs. */
export const FAKE_PICTURES_PER_SECOND = 15;

/** What the fake's picker lists: a computer's screen and three windows, as `MacScreen::sources` lists them. */
export const fakeScreenSources: ScreenSource[] = [
  { id: "0", kind: "screen", title: "" },
  { id: "101", kind: "window", title: "Notes: Summer trip" },
  { id: "102", kind: "window", title: "Photos" },
  { id: "103", kind: "window", title: "Calendar: August" },
];

/** A picture of one dark pixel, where no canvas draws one (the unit tests' DOM). */
const PIXEL_JPEG =
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

/**
 * The other person's camera, picture `frame`: a figure before a wall in the design's greens, which moves a little, so
 * that a screenshot shows a video and not a person. As a JPEG in base64.
 */
export function fakePeerPicture(frame: number): string {
  // jsdom has no canvas, and says so on the console.
  if (typeof document === "undefined" || navigator.userAgent.includes("jsdom")) return PIXEL_JPEG;
  const canvas = document.createElement("canvas");
  const context = canvas.getContext?.("2d");
  if (!context) return PIXEL_JPEG;
  [canvas.width, canvas.height] = [480, 640];
  const wall = context.createLinearGradient(0, 0, 480, 640);
  wall.addColorStop(0, "#3a6647");
  wall.addColorStop(1, "#1c2721");
  context.fillStyle = wall;
  context.fillRect(0, 0, 480, 640);
  context.fillStyle = "#2c5237";
  context.fillRect(300, 80, 140, 200);
  const sway = Math.sin(frame / 12) * 8;
  context.fillStyle = "#dce8dd";
  context.beginPath();
  context.arc(240 + sway, 300, 82, 0, 2 * Math.PI);
  context.fill();
  context.beginPath();
  context.ellipse(240 + sway / 2, 640, 190, 230, 0, Math.PI, 2 * Math.PI);
  context.fill();
  const url = canvas.toDataURL("image/jpeg", 0.8);
  const prefix = "data:image/jpeg;base64,";
  return url.startsWith(prefix) ? url.slice(prefix.length) : PIXEL_JPEG;
}

/** The call log's row of a call that ended, as `history::entries` in src-tauri/src/calls/history.rs makes it. */
function logEntryOf({ call, answeredAtMs: takenAtMs }: Entry, reason: string, endedAtMs: number): CallLogEntry {
  const incoming = call.direction === "incoming";
  const outcome: CallLogOutcome =
    takenAtMs !== null ? "answered" : incoming ? (reason === "declined" ? "declined" : "missed") : "notAnswered";
  return {
    callId: call.callId,
    groupIdHex: call.groupIdHex,
    direction: call.direction,
    video: call.video,
    outcome,
    startedAtMs: call.invitedAtMs,
    durationSecs: takenAtMs === null ? null : Math.max(0, Math.floor((endedAtMs - takenAtMs) / 1000)),
    // One's own call stopped before the other person said anything has no word from them.
    peerAccountIdHex: !incoming && takenAtMs === null && reason === "user_hangup" ? null : call.peerAccountIdHex,
  };
}

/** As `history::page`: the newest first, after the cursor, 50 rows unless asked for 1 to 200. */
export function callLogPage(rows: readonly CallLogEntry[], query: CallLogQuery): CallLogPage {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
  const group = query.groupIdHex?.trim().toLowerCase() || null;
  const after = query.after ?? null;
  const older = (row: CallLogEntry) =>
    after === null ||
    row.startedAtMs < after.startedAtMs ||
    (row.startedAtMs === after.startedAtMs && row.callId < after.callId);
  const matching = [...rows]
    .sort((a, b) => b.startedAtMs - a.startedAtMs || (a.callId < b.callId ? 1 : a.callId > b.callId ? -1 : 0))
    .filter((row) => (group === null || row.groupIdHex === group) && (!query.missedOnly || row.outcome === "missed"))
    .filter(older);
  const entries = matching.slice(0, limit);
  const last = entries.at(-1);
  const next = matching.length > limit && last ? { startedAtMs: last.startedAtMs, callId: last.callId } : null;
  return { entries, next };
}

const live = (call: Call) => call.state.type !== "ended";

export type FakeCallState = ReturnType<typeof createFakeCalls>;

export function createFakeCalls(
  subscriptions: FakeSubscriptionState,
  conversations: FakeConversationState,
  seedChats: (accountIdHex: string) => FakeChat[],
  emit: FakeContext["emit"] = () => {},
  /** A phone: its call plugin moves the sound and says where it went. */
  phone = false,
) {
  const byAccount = new Map<string, Entry[]>();
  const followers = new Map<string, string>();
  /** The subscriptions of `openCallPictures`, by the call they follow. */
  const pictureFollowers = new Map<string, string>();
  let frame = 0;
  let waiting: FakeCallScenario | null = null;
  let available = true;
  /** Screen sharing: a computer can, a phone cannot. */
  const screens = { available: !phone, sources: fakeScreenSources, access: true };
  /** What each account shares of its screen. */
  const shared = new Map<string, ScreenShare>();
  /** The call log of each account, and who follows its changes. */
  const logs = new Map<string, CallLogEntry[]>();
  const logFollowers = new Map<string, string>();
  let logRevision = 0;
  let pendingLog: CallLogEntry[] = [];

  const logOf = (accountIdHex: string) => {
    let log = logs.get(accountIdHex);
    if (!log) {
      logs.set(accountIdHex, (log = pendingLog));
      pendingLog = [];
    }
    return log;
  };
  const logChanged = (accountIdHex: string) => {
    logRevision += 1;
    for (const [subId, account] of logFollowers) {
      if (account === accountIdHex) subscriptions.sendUpdate(subId, { latest: () => ({ revision: logRevision }) });
    }
  };

  const entriesOf = (accountIdHex: string) => {
    let entries = byAccount.get(accountIdHex);
    if (!entries) byAccount.set(accountIdHex, (entries = []));
    return entries;
  };
  const listOf = (accountIdHex: string): CallList => ({
    calls: entriesOf(accountIdHex).map(({ call }) => call),
    screen: shared.get(accountIdHex) ?? null,
  });
  const changed = (accountIdHex: string) => {
    for (const [subId, account] of followers) {
      if (account === accountIdHex) subscriptions.sendUpdate(subId, { latest: () => listOf(accountIdHex) });
    }
  };
  const busy = (accountIdHex: string) => entriesOf(accountIdHex).some(({ call }) => live(call));
  const end = (accountIdHex: string, entry: Entry, reason: string) => {
    entry.call = { ...entry.call, state: { type: "ended", reason } };
    clearInterval(entry.peerTimer);
    // What was shared in the call stops with it.
    if (shared.get(accountIdHex)?.callId === entry.call.callId) shared.delete(accountIdHex);
    changed(accountIdHex);
    writeLine(accountIdHex, entry, reason);
    logOf(accountIdHex).push(logEntryOf(entry, reason, Date.now()));
    logChanged(accountIdHex);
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
  /** Whether pictures go between the two: the call was taken and its connection is up. */
  const flowing = ({ call }: Entry) => call.state.type === "connecting" && call.media === "connected";
  /** The other person's camera sends a picture to each follower of the call, as `CallPictures` in Rust. */
  const peerPicture = (entry: Entry) => {
    if (!entry.peerCamera || !flowing(entry)) return;
    const { callId } = entry.call;
    for (const [subId, followed] of pictureFollowers) {
      if (followed !== callId) continue;
      subscriptions.sendUpdate(subId, {
        latest: () => ({ callId, width: 480, height: 640, jpegBase64: fakePeerPicture((frame += 1)) }),
      });
    }
  };
  const setPeerCamera = (entry: Entry, on: boolean) => {
    entry.peerCamera = on;
    clearInterval(entry.peerTimer);
    if (on && live(entry.call)) entry.peerTimer = setInterval(() => peerPicture(entry), 1000 / FAKE_PICTURES_PER_SECOND);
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
      route: "earpiece",
      answeredAtMs: null,
      camera: false,
      picturesSent: 0,
      peerCamera: false,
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

  /** The call `callId` of any account, over or not. */
  const anyEntry = (callId: string) =>
    [...byAccount.values()].flatMap((entries) => entries).find((entry) => entry.call.callId === callId);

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
      if (scenario === "incoming-video") {
        const callId = control.ring({ video: true });
        if (callId !== null) control.peerCamera(callId, true);
        return callId;
      }
      const direct = firstDirect(accountIdHex);
      if (!direct || busy(accountIdHex)) return null;
      const video = scenario === "video";
      const entry = add(accountIdHex, newCall(direct.groupIdHex, direct.peer, "outgoing", video));
      entry.mediaFails = scenario === "failed";
      if (video) setPeerCamera(entry, true);
      setTimeout(() => control.answer(entry.call.callId), FAKE_ANSWER_MS);
      return entry.call.callId;
    },
    isMuted(callId) {
      return anyEntry(callId)?.muted ?? false;
    },
    peerCamera(callId, on) {
      const found = liveEntry(callId);
      if (found) setPeerCamera(found.entry, on);
    },
    isCameraOn(callId) {
      return anyEntry(callId)?.camera ?? false;
    },
    picturesSent(callId) {
      return anyEntry(callId)?.picturesSent ?? 0;
    },
    setAvailable(on) {
      available = on;
    },
    screen({ available: can, sources, access }) {
      if (can !== undefined) screens.available = can;
      if (sources !== undefined) screens.sources = sources;
      if (access !== undefined) screens.access = access;
    },
    sharedScreen() {
      const accountIdHex = subscriptions.active()?.accountIdHex;
      return accountIdHex === undefined ? null : (shared.get(accountIdHex) ?? null);
    },
    endScreenShare() {
      const accountIdHex = subscriptions.active()?.accountIdHex;
      if (accountIdHex === undefined || !shared.delete(accountIdHex)) return;
      changed(accountIdHex);
    },
    liveCallId() {
      const accountIdHex = subscriptions.active()?.accountIdHex;
      if (accountIdHex === undefined) return null;
      return entriesOf(accountIdHex).find(({ call }) => live(call))?.call.callId ?? null;
    },
    routeOf(callId) {
      return anyEntry(callId)?.route ?? null;
    },
    system(callId, { route, muted }) {
      const found = liveEntry(callId);
      if (!phone || !found) return;
      if (route !== undefined) found.entry.route = route;
      if (muted !== undefined) found.entry.muted = muted;
      audioChanged(found.entry);
    },
    log(entries) {
      const accountIdHex = subscriptions.active()?.accountIdHex;
      if (accountIdHex === undefined) {
        pendingLog.push(...entries);
        return;
      }
      logOf(accountIdHex).push(...entries);
      logChanged(accountIdHex);
    },
  };

  /** As the call plugin's `callAudioChanged`, a moment later: the system answers after it has moved the sound. */
  const audioChanged = (entry: Entry) => {
    const audio = { callId: entry.call.callId, route: entry.route, muted: entry.muted };
    setTimeout(() => emit("callAudioChanged", { audio }), 0);
  };

  return {
    control,
    phone,
    audioChanged,
    entriesOf,
    listOf,
    changed,
    busy,
    end,
    add,
    connect,
    newCall,
    flowing,
    followPictures(subId: string, callId: string) {
      pictureFollowers.set(subId, callId);
    },
    available: () => available,
    screens,
    shared,
    logOf,
    revision: () => logRevision,
    followLog(subId: string, accountIdHex: string) {
      logFollowers.set(subId, accountIdHex);
    },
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

    async setCallSpeaker(scopeId: string, callId: string, speaker: boolean) {
      return inScope<null>(scopeId, true, (accountIdHex) => {
        const entry = liveCall(accountIdHex, callId);
        if (!entry) return refuse("notFound");
        // A computer's sound goes where its settings say. A phone's call plugin moves it, and says where it went.
        if (fake.phone) {
          entry.route = speaker ? "speaker" : "earpiece";
          fake.audioChanged(entry);
        }
        return ok(null);
      });
    },

    async setCallCamera(scopeId: string, callId: string, on: boolean) {
      return inScope<null>(scopeId, true, (accountIdHex) => {
        const entry = liveCall(accountIdHex, callId);
        if (!entry) return refuse("notFound");
        entry.camera = on;
        return ok(null);
      });
    },

    async sendCallPicture(scopeId: string, callId: string, jpegBase64: string) {
      return inScope<null>(scopeId, true, (accountIdHex) => {
        const entry = liveCall(accountIdHex, callId);
        if (!entry) return refuse("notFound");
        // As `I420::from_jpeg`: a JPEG starts with FF D8, `/9j/` in base64.
        if (!jpegBase64.startsWith("/9j/")) return refuse("badPicture");
        if (entry.camera && fake.flowing(entry)) entry.picturesSent += 1;
        return ok(null);
      });
    },

    async screenShareAvailable() {
      return fake.screens.available;
    },

    async callScreenSources(scopeId: string) {
      return inScope<ScreenSource[]>(scopeId, true, () => {
        if (!fake.screens.available) return refuse("screenUnavailable");
        if (!fake.screens.access) return refuse("noScreenAccess");
        return ok(fake.screens.sources);
      });
    },

    async shareCallScreen(scopeId: string, callId: string, sourceId: string) {
      return inScope<ScreenShare>(scopeId, true, (accountIdHex) => {
        const entry = liveCall(accountIdHex, callId);
        if (!entry) return refuse("notFound");
        if (entry.call.state.type !== "connecting") return refuse("wrongState");
        if (!fake.screens.available) return refuse("screenUnavailable");
        if (!fake.screens.access) return refuse("noScreenAccess");
        const source = fake.screens.sources.find((each) => each.id === sourceId);
        if (!source) return refuse("screenUnavailable");
        const share = { callId, source };
        fake.shared.set(accountIdHex, share);
        fake.changed(accountIdHex);
        return ok(share);
      });
    },

    async stopCallScreen(scopeId: string, callId: string) {
      return inScope<null>(scopeId, true, (accountIdHex) => {
        if (!liveCall(accountIdHex, callId)) return refuse("notFound");
        if (fake.shared.get(accountIdHex)?.callId === callId) {
          fake.shared.delete(accountIdHex);
          fake.changed(accountIdHex);
        }
        return ok(null);
      });
    },

    async openScreenAccessSettings() {
      return false;
    },

    async openCallPictures(scopeId: string, callId: string, channel: ChannelId) {
      // As `CallPictures::IN_FLIGHT`: one at a time, the latest picture; the snapshot is always none.
      const opened = subscriptions.openSubscription<CallPicture | null>(scopeId, channel, null, 1);
      if (opened.status === "ok") fake.followPictures(opened.data.subId, callId);
      return opened;
    },

    async openCallChanges(scopeId: string, channel: ChannelId) {
      const accountIdHex = subscriptions.accountOf(scopeId);
      const snapshot: CallList = accountIdHex === undefined ? { calls: [], screen: null } : fake.listOf(accountIdHex);
      // As `CallChanges::IN_FLIGHT`: one at a time, the latest list.
      const opened = subscriptions.openSubscription(scopeId, channel, snapshot, 1);
      if (opened.status === "ok" && accountIdHex !== undefined) fake.follow(opened.data.subId, accountIdHex);
      return opened;
    },

    async callLog(scopeId: string, query: CallLogQuery) {
      return inScope<CallLogPage>(scopeId, true, (accountIdHex) => {
        const group = query.groupIdHex?.trim();
        if (group && !/^([0-9a-fA-F]{2}){1,1024}$/.test(group)) return fail({ code: "InvalidHex", details: "invalid hex" });
        return ok(callLogPage(fake.logOf(accountIdHex), query));
      });
    },

    async openCallLogChanges(scopeId: string, channel: ChannelId) {
      const accountIdHex = subscriptions.accountOf(scopeId);
      // As `CallLogChanges::IN_FLIGHT`: one at a time, the latest count.
      const opened = subscriptions.openSubscription(scopeId, channel, { revision: fake.revision() }, 1);
      if (opened.status === "ok" && accountIdHex !== undefined) fake.followLog(opened.data.subId, accountIdHex);
      return opened;
    },
  };
}) satisfies FakeArea;
