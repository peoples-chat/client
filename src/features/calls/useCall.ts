// SPDX-License-Identifier: AGPL-3.0-only
// The account's call for the screens of #995: the back end's `callChanged` subscription feeds the machine (machine.ts),
// with what the media engine in the back end says in each call's `media` (core/crates/calls/src/media.rs), and the user's
// actions go to the call commands (core/crates/domain/src/api/calls.rs, docs/calls.md). Speaker goes to the phone's call
// plugin through the back end (plugins/call/README.md).
import { useCallback, useEffect, useReducer, useState } from "react";
import { unwrap } from "../../backend/call";
import type { Call, CallList, Participant, ScreenShare } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { followSubscription } from "../../backend/subscription";
import { useLatest } from "../../ui";
import { type CallEvent, type CallMachine, idle, isTerminal, reduce } from "./machine";

export interface UseCall {
  machine: CallMachine;
  /** The others in the call shown, in the order they joined (a group call's tiles, #1013); none while idle. */
  participants: readonly Participant[];
  /** What this device shares of its screen in the shown call (#1068); `null` while nothing. */
  screen: ScreenShare | null;
  /** Why the last action was refused (show it with `userFacingError`); cleared by the next one. */
  error: unknown;
  /** Rings the other person of the chat. Answers why it was refused, or null. */
  start(groupIdHex: string, video: boolean): Promise<unknown>;
  accept(): Promise<void>;
  decline(): Promise<void>;
  /** Hangs up, or stops ringing out. */
  end(): Promise<void>;
  /** Turns the microphone off (the other side hears silence) or on again. */
  setMuted(muted: boolean): Promise<void>;
  /**
   * Puts the sound on the loudspeaker, or back to the earpiece or headset: the phone's call plugin (#1000), which says
   * where it went with `callAudioChanged`. A computer's sound stays where its settings say.
   */
  setSpeaker(speaker: boolean): Promise<void>;
  /**
   * "Ring again" in a group call's "Add people" (#1067): the chat's members who are not in the call ring again, under
   * the same call. Answers why it was refused, or null; the sheet says it, the call screen does not.
   */
  ringAgain(): Promise<unknown>;
  /** Closes the screen of a call that is over. */
  dismiss(): void;
}

const noParticipants: readonly Participant[] = [];

interface Scoped {
  scopeId: string | null;
  machine: CallMachine;
}

/** The call of the account whose scope is `scopeId`; idle without one. */
export function useCall(scopeId: string | null): UseCall {
  const backend = useBackend();
  // A machine belongs to its scope: another account's call is not this one's.
  const [scoped, dispatchScoped] = useReducer(
    (state: Scoped, { scopeId: of, events }: { scopeId: string | null; events: readonly CallEvent[] }): Scoped => {
      const machine = state.scopeId === of ? state.machine : idle;
      return { scopeId: of, machine: events.reduce(reduce, machine) };
    },
    { scopeId, machine: idle },
  );
  const machine = scoped.scopeId === scopeId ? scoped.machine : idle;
  const current = useLatest(machine);
  // A refusal belongs to the call shown when it came (none for `start`): another call does not show it.
  const shownId = (shown: CallMachine) => (shown.phase === "idle" ? null : shown.call.callId);
  const [failure, setFailure] = useState<{ reason: unknown; callId: string | null }>({ reason: null, callId: null });
  const setError = useCallback(
    (reason: unknown) => setFailure({ reason, callId: shownId(current.current) }),
    [current],
  );
  const error = failure.callId === shownId(machine) ? failure.reason : null;
  // The latest list, of this scope, for who is in the call shown.
  const [latest, setLatest] = useState<{ scopeId: string | null; calls: readonly Call[] }>({ scopeId, calls: [] });
  const shownCall = latest.scopeId === scopeId ? latest.calls.find(({ callId }) => callId === shownId(machine)) : undefined;
  const participants = shownCall?.participants ?? noParticipants;
  // The back end's list says what is shared, and in which call; it stops there with the call or the window.
  const [shared, setShared] = useState<{ scopeId: string | null; screen: ScreenShare | null }>({ scopeId, screen: null });
  const screen =
    shared.scopeId === scopeId && shared.screen !== null && shared.screen.callId === shownId(machine) ? shared.screen : null;

  const dispatch = useCallback(
    (...events: CallEvent[]) => dispatchScoped({ scopeId, events }),
    [scopeId],
  );

  useEffect(() => {
    if (scopeId === null) return;
    // Each failed connection is ended once, so that the other side hears it; the screen keeps saying why.
    const ended = new Set<string>();
    const calls = ({ calls, screen }: CallList) => {
      setShared({ scopeId, screen: screen ?? null });
      const atMs = Date.now();
      const media: CallEvent[] = calls.flatMap(({ callId, media }) =>
        media === "waiting" ? [] : [{ type: "media" as const, callId, status: media, atMs }],
      );
      dispatch({ type: "calls", calls, atMs }, ...media);
      setLatest({ scopeId, calls });
      for (const call of calls) {
        if (call.media !== "failed" || call.state.type !== "connecting" || ended.has(call.callId)) continue;
        ended.add(call.callId);
        void backend.commands.endCall(scopeId, call.callId).catch(() => {});
      }
    };
    return followSubscription<CallList>(backend, (channel) => backend.commands.openCallChanges(scopeId, channel), {
      onSnapshot: calls,
      onUpdate: calls,
    });
  }, [backend, scopeId, dispatch]);

  const act = useCallback(
    async (work: (scopeId: string, callId: string) => Promise<unknown>) => {
      const { current: shown } = current;
      if (scopeId === null || shown.phase === "idle" || isTerminal(shown.phase)) return;
      setError(null);
      try {
        await work(scopeId, shown.call.callId);
      } catch (reason) {
        setError(reason);
      }
    },
    [scopeId],
  );

  return {
    machine,
    participants,
    screen,
    error,
    async start(groupIdHex, video) {
      if (scopeId === null) return null;
      setError(null);
      try {
        const call = await unwrap(backend.commands.startCall(scopeId, groupIdHex, video));
        dispatch({ type: "started", call, atMs: Date.now() });
        return null;
      } catch (reason) {
        setError(reason);
        return reason;
      }
    },
    accept: () => act((scope, callId) => unwrap(backend.commands.acceptCall(scope, callId))),
    decline: () => act((scope, callId) => unwrap(backend.commands.declineCall(scope, callId))),
    end: () => act((scope, callId) => unwrap(backend.commands.endCall(scope, callId))),
    setMuted: (muted) => act((scope, callId) => unwrap(backend.commands.setCallMuted(scope, callId, muted))),
    setSpeaker: (speaker) => act((scope, callId) => unwrap(backend.commands.setCallSpeaker(scope, callId, speaker))),
    async ringAgain() {
      const { current: shown } = current;
      if (scopeId === null || shown.phase === "idle" || isTerminal(shown.phase)) return null;
      try {
        await unwrap(backend.commands.ringAgain(scopeId, shown.call.callId));
        return null;
      } catch (reason) {
        return reason;
      }
    },
    dismiss: () => dispatch({ type: "dismissed" }),
  };
}
