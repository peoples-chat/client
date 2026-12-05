// SPDX-License-Identifier: AGPL-3.0-only
// The account's call for the screens of #995: the back end's `callChanged` subscription and the media engine feed the
// machine (machine.ts), and the user's actions go to the call commands (src-tauri/src/commands/calls.rs, docs/calls.md).
import { useCallback, useEffect, useReducer, useState } from "react";
import { unwrap } from "../../backend/call";
import type { CallList } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { followSubscription } from "../../backend/subscription";
import { useLatest } from "../../ui";
import { type CallEvent, type CallMachine, idle, isTerminal, reduce } from "./machine";
import { useCallMedia } from "./media";

export interface UseCall {
  machine: CallMachine;
  /** Why the last action was refused (show it with `userFacingError`); cleared by the next one. */
  error: unknown;
  start(groupIdHex: string, video: boolean): Promise<void>;
  accept(): Promise<void>;
  decline(): Promise<void>;
  /** Hangs up, or stops ringing out. */
  end(): Promise<void>;
  /** Closes the screen of a call that is over. */
  dismiss(): void;
}

interface Scoped {
  scopeId: string | null;
  machine: CallMachine;
}

/** The call of the account whose scope is `scopeId`; idle without one. */
export function useCall(scopeId: string | null): UseCall {
  const backend = useBackend();
  const media = useCallMedia();
  // A machine belongs to its scope: another account's call is not this one's.
  const [scoped, dispatchScoped] = useReducer(
    (state: Scoped, { scopeId: of, event }: { scopeId: string | null; event: CallEvent | null }): Scoped => {
      const machine = state.scopeId === of ? state.machine : idle;
      return { scopeId: of, machine: event ? reduce(machine, event) : machine };
    },
    { scopeId, machine: idle },
  );
  const [error, setError] = useState<unknown>(null);
  const machine = scoped.scopeId === scopeId ? scoped.machine : idle;
  const current = useLatest(machine);

  const dispatch = useCallback((event: CallEvent) => dispatchScoped({ scopeId, event }), [scopeId]);

  useEffect(() => {
    if (scopeId === null) return;
    const calls = ({ calls }: CallList) => dispatch({ type: "calls", calls, atMs: Date.now() });
    const stop = followSubscription<CallList>(backend, (channel) => backend.commands.openCallChanges(scopeId, channel), {
      onSnapshot: calls,
      onUpdate: calls,
    });
    const stopMedia = media.listenMedia(({ callId, status }) => {
      dispatch({ type: "media", callId, status, atMs: Date.now() });
      // The other side hears that it is over; the screen keeps saying why.
      if (status === "failed") void backend.commands.endCall(scopeId, callId).catch(() => {});
    });
    return () => {
      stop();
      stopMedia();
    };
  }, [backend, media, scopeId, dispatch]);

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
    error,
    async start(groupIdHex, video) {
      if (scopeId === null) return;
      setError(null);
      try {
        const call = await unwrap(backend.commands.startCall(scopeId, groupIdHex, video));
        dispatch({ type: "started", call, atMs: Date.now() });
      } catch (reason) {
        setError(reason);
      }
    },
    accept: () => act((scope, callId) => unwrap(backend.commands.acceptCall(scope, callId))),
    decline: () => act((scope, callId) => unwrap(backend.commands.declineCall(scope, callId))),
    end: () => act((scope, callId) => unwrap(backend.commands.endCall(scope, callId))),
    dismiss: () => dispatch({ type: "dismissed" }),
  };
}
