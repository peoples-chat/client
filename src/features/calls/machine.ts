// SPDX-License-Identifier: AGPL-3.0-only
// The call the screens show (boards 1.7.2 Incoming call and 1.7.3 Voice call), as a pure state machine: what comes in
// is the back end's call list (`openCallChanges`, core/crates/calls/src/machine.rs, docs/calls.md), the answer to
// `startCall`, and what the media engine says (#996). No clocks and no I/O: every event carries its time.
// The back end's states and reasons are Pika's (`CallStatus` and `call.end`/`call.reject`, rust/src/core/call_control.rs
// at dd226e2); White Noise has no calls.
import type { Call, CallDirection } from "../../backend/backend";

export type CallPhase =
  | "idle"
  /** Outgoing: it rings at the other end. */
  | "ringingOut"
  /** Incoming: it rings here (board 1.7.2). */
  | "ringingIn"
  /** Taken: the two set up the connection. */
  | "connecting"
  /** The media flows: the timer runs (board 1.7.3). */
  | "connected"
  /** Hung up, by either side, or taken on another device. */
  | "ended"
  /** Nobody answered: an incoming call that rang out or that the caller stopped, or an outgoing one that rang out. */
  | "missed"
  /** Refused: by the other person, here, on another of this account's devices, or because the other was busy. */
  | "declined"
  /** It could not be set up: the invite was not sent, the chat is not for calls, or the connection failed. */
  | "failed";

export const terminalPhases = ["ended", "missed", "declined", "failed"] as const;
export type TerminalPhase = (typeof terminalPhases)[number];
type LivePhase = Exclude<CallPhase, "idle" | TerminalPhase>;

/** What the screens show of a call: who, which way, voice or video, and whether it is a group's (#1013). */
export interface CallInfo {
  callId: string;
  groupIdHex: string;
  peerAccountIdHex: string;
  direction: CallDirection;
  video: boolean;
  invitedAtMs: number;
  /** A group call: a mesh of up to `MAX_IN_CALL`, shown as tiles (boards 1.7.4 and 2.1.5). */
  group: boolean;
}

/** As `MAX_IN_CALL` in core/crates/calls/src/machine.rs: how many people can be in one call. */
export const MAX_IN_CALL = 4;

export type CallMachine =
  | { phase: "idle" }
  | { phase: Exclude<LivePhase, "connected">; call: CallInfo }
  | { phase: "connected"; call: CallInfo; connectedAtMs: number }
  | {
      phase: TerminalPhase;
      call: CallInfo;
      /** The back end's reason (Pika's, or one this device notes), or `media_failed`. */
      reason: string;
      /** When it connected, if it did. */
      connectedAtMs: number | null;
      endedAtMs: number;
    };

/** The reason of a call whose connection failed. The back end never says it: the media engine does. */
export const MEDIA_FAILED = "media_failed";

export type CallEvent =
  /** The back end's call list, at once or as an update. */
  | { type: "calls"; calls: readonly Call[]; atMs: number }
  /** `startCall` answered with the call: it is followed even when the list says no more of it than that it ended. */
  | { type: "started"; call: Call; atMs: number }
  /** The media engine: the connection is up, or could not be made. */
  | { type: "media"; callId: string; status: "connected" | "failed"; atMs: number }
  /** The user closed the screen of a call that is over. */
  | { type: "dismissed" };

export const idle: CallMachine = { phase: "idle" };

export const isTerminal = (phase: CallPhase): phase is TerminalPhase =>
  (terminalPhases as readonly CallPhase[]).includes(phase);
const isLive = (machine: CallMachine) => machine.phase !== "idle" && !isTerminal(machine.phase);

const infoOf = ({ callId, groupIdHex, peerAccountIdHex, direction, video, invitedAtMs, group }: Call): CallInfo => ({
  callId,
  groupIdHex,
  peerAccountIdHex,
  direction,
  video,
  invitedAtMs,
  group,
});

/** Whether a call of the list is one this account is in or that rings here: a group call that goes on without it is not. */
const isLiveCall = ({ state }: Call) => state.type !== "ended" && state.type !== "joinable";

/**
 * Where a call that is over goes, by the reason the back end gives (docs/calls.md, "Rules"), which way it went, and
 * whether it was taken.
 */
export function terminalPhaseOf(reason: string, direction: CallDirection, taken: boolean): TerminalPhase {
  switch (reason) {
    case "declined":
    case "busy":
    case "declined_elsewhere":
      return "declined";
    case "timeout":
      return "missed";
    case "user_hangup":
      // An incoming call that the caller stopped before it was taken is a missed call; one's own call stopped is ended.
      return direction === "incoming" && !taken ? "missed" : "ended";
    case "answered_elsewhere":
    case "glare":
    // This account was removed from the group during the call.
    case "removed":
      return "ended";
    default:
      // `publish_failed`, `unsupported_group`, `media_failed`, `full` (others joined first: the call has four people),
      // and any reason a newer app may send.
      return "failed";
  }
}

const livePhaseOf = (call: Call): Exclude<LivePhase, "connected"> | null => {
  switch (call.state.type) {
    case "offering":
      return "ringingOut";
    case "ringing":
      return "ringingIn";
    case "connecting":
      return "connecting";
    case "joinable":
    case "ended":
      return null;
  }
};

const end = (machine: CallMachine & { call: CallInfo }, reason: string, atMs: number): CallMachine => {
  const taken = machine.phase === "connecting" || machine.phase === "connected";
  return {
    phase: terminalPhaseOf(reason, machine.call.direction, taken),
    call: machine.call,
    reason,
    connectedAtMs: machine.phase === "connected" ? machine.connectedAtMs : null,
    endedAtMs: atMs,
  };
};

/** Follows `call`, which is the one the machine shows or one that takes its place. */
function follow(machine: CallMachine, call: Call, atMs: number): CallMachine {
  const same = machine.phase !== "idle" && machine.call.callId === call.callId;
  if (same && isTerminal(machine.phase)) return machine;
  const first = livePhaseOf(call) ?? (call.direction === "outgoing" ? "ringingOut" : "ringingIn");
  const current = same ? machine : { phase: first, call: infoOf(call) };
  // A group call that goes on without this account is over for the screen: it rang out, was declined or left. The
  // chat's banner offers to join it again (CallBanner.tsx).
  if (call.state.type === "ended" || call.state.type === "joinable") return end(current, call.state.reason, atMs);
  const phase = livePhaseOf(call);
  if (phase === null || current.phase === phase) return current;
  // The back end has no `connected`: the media engine says it, and a later list does not take it back.
  if (current.phase === "connected" && phase === "connecting") return current;
  return { phase, call: current.call };
}

export function reduce(machine: CallMachine, event: CallEvent): CallMachine {
  switch (event.type) {
    case "calls": {
      const following = machine.phase === "idle" ? undefined : machine.call.callId;
      const followed = event.calls.find(({ callId }) => callId === following);
      const liveOther = event.calls.find((call) => call.callId !== following && isLiveCall(call));
      if (followed && isLive(machine)) {
        // Glare: this device's call gave way to the other person's, which it took at once.
        if (followed.state.type === "ended" && followed.state.reason === "glare" && liveOther) {
          return follow(idle, liveOther, event.atMs);
        }
        return follow(machine, followed, event.atMs);
      }
      // A new call takes the place of none, or of one that is over: there is one live call at most. A list without the
      // call shown is older than the answer to `startCall`, so it changes nothing.
      if (liveOther && !isLive(machine)) return follow(idle, liveOther, event.atMs);
      return machine;
    }
    case "started": {
      const same = machine.phase !== "idle" && machine.call.callId === event.call.callId;
      if (!same && isLive(machine)) return machine;
      return follow(same ? machine : idle, event.call, event.atMs);
    }
    case "media": {
      if (machine.phase === "idle" || machine.call.callId !== event.callId || !isLive(machine)) return machine;
      if (event.status === "failed") return end(machine, MEDIA_FAILED, event.atMs);
      if (machine.phase === "connected") return machine;
      // The list that says it was taken may come after the media: a call that is up was taken.
      return { phase: "connected", call: machine.call, connectedAtMs: event.atMs };
    }
    case "dismissed":
      return machine.phase !== "idle" && isTerminal(machine.phase) ? idle : machine;
  }
}

/** The timer of board 1.7.3: how long the call has been connected, or was. */
export function durationMs(machine: CallMachine, nowMs: number): number | null {
  if (machine.phase === "connected") return Math.max(0, nowMs - machine.connectedAtMs);
  if ("endedAtMs" in machine && machine.connectedAtMs !== null) return Math.max(0, machine.endedAtMs - machine.connectedAtMs);
  return null;
}

/** As a clock says it: `4:12`, and `1:04:12` from an hour on. */
export function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = `${hours > 0 ? pad(minutes) : minutes}:${pad(seconds % 60)}`;
  return hours > 0 ? `${hours}:${rest}` : rest;
}

export type CallAction = "accept" | "decline" | "message" | "speaker" | "camera" | "mute" | "screen" | "end" | "minimise" | "addPeople";

/**
 * The buttons of each board, in their order: Decline, Message and Accept while it rings here (1.7.2); Speaker, Turn
 * camera on, Mute and End call, and Minimise in the header, from the moment the call is placed or taken (1.7.3); in a
 * group call camera, Mute, Speaker and Leave call (1.7.4, 2.1.5), and Add people in the header (#1067; a call of two
 * has none). Share screen after Mute once it was taken (2.1.5, #1068), which the screen shows only where the screen can
 * be shared.
 */
export function actionsOf(machine: CallMachine): readonly CallAction[] {
  switch (machine.phase) {
    case "ringingIn":
      return ["decline", "message", "accept"];
    case "ringingOut":
      return machine.call.group
        ? ["minimise", "addPeople", "camera", "mute", "speaker", "end"]
        : ["minimise", "speaker", "camera", "mute", "end"];
    case "connecting":
    case "connected":
      return machine.call.group
        ? ["minimise", "addPeople", "camera", "mute", "screen", "speaker", "end"]
        : ["minimise", "speaker", "camera", "mute", "screen", "end"];
    default:
      return [];
  }
}
