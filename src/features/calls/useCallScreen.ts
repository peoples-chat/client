// SPDX-License-Identifier: AGPL-3.0-only
// Sharing the screen in a call (#1068): the picker reads the screens and windows from the back end (`callScreenSources`),
// and what is chosen goes on the call's video track there (`shareCallScreen`, core/crates/calls/src/screen.rs). The call
// list says what is shared (`useCall`'s `screen`). White Noise has no calls; the button is board 2.1.5's (d-call).
import { useEffect, useState } from "react";
import { type Backend, type ScreenShare, type ScreenSource, commandErrorOf } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { isTerminal, type CallMachine } from "./machine";

/** The picker of what to share. */
export type ScreenPicker =
  | { status: "closed" }
  | { status: "loading" }
  | { status: "ready"; sources: readonly ScreenSource[] }
  /** The system does not let the app record the screen: on macOS, until it is allowed in System Settings. */
  | { status: "noAccess" }
  | { status: "failed"; error: unknown };

export interface CallScreenShare {
  /** Whether this device can share its screen: a Mac with the media engine. */
  available: boolean;
  /** What is shared in this call; `null` while nothing. */
  sharing: ScreenShare | null;
  picker: ScreenPicker;
  /** What the picker found last, to name what is shared. */
  sources: readonly ScreenSource[];
  /** Opens the picker and reads what can be shared. */
  choose(): void;
  closePicker(): void;
  /** Shares `source` in place of the camera; the picker closes once it is shared. */
  share(source: ScreenSource): Promise<void>;
  /** Stops sharing: the camera's pictures go again if it is on. */
  stop(): Promise<void>;
  /** Opens the system's settings where screen recording is allowed. */
  openSettings(): void;
}

/** Asked once per back end. */
const availability = new WeakMap<Backend, Promise<boolean>>();

function screenShareAvailable(backend: Backend): Promise<boolean> {
  let known = availability.get(backend);
  if (!known) {
    known = backend.commands.screenShareAvailable().catch(() => false);
    availability.set(backend, known);
  }
  return known;
}

/** A picker that failed for want of access says how to give it; any other failure says why. */
function failedPicker(reason: unknown): ScreenPicker {
  const error = commandErrorOf(reason);
  return error?.code === "Call" && error.problem === "noScreenAccess" ? { status: "noAccess" } : { status: "failed", error: reason };
}

/**
 * Sharing the screen in the call `machine` shows, in the scope `scopeId`; `sharing` is what the back end's call list says
 * is shared.
 */
export function useCallScreen(scopeId: string, machine: CallMachine, sharing: ScreenShare | null): CallScreenShare {
  const backend = useBackend();
  const callId = machine.phase === "idle" ? null : machine.call.callId;
  const live = machine.phase !== "idle" && !isTerminal(machine.phase);
  const [available, setAvailable] = useState(false);
  const [picker, setPicker] = useState<{ callId: string | null; picker: ScreenPicker }>({ callId, picker: { status: "closed" } });
  const [sources, setSources] = useState<readonly ScreenSource[]>([]);

  useEffect(() => {
    let current = true;
    void screenShareAvailable(backend).then((answer) => {
      if (current) setAvailable(answer);
    });
    return () => {
      current = false;
    };
  }, [backend]);

  // The picker belongs to its call, and closes with it.
  const shown = picker.callId === callId && live ? picker.picker : ({ status: "closed" } as const);
  const set = (next: ScreenPicker) => setPicker({ callId, picker: next });

  const load = async () => {
    set({ status: "loading" });
    try {
      const sources = await unwrap(backend.commands.callScreenSources(scopeId));
      setSources(sources);
      setPicker((now) => (now.callId === callId && now.picker.status === "loading" ? { callId, picker: { status: "ready", sources } } : now));
    } catch (reason) {
      setPicker((now) => (now.callId === callId && now.picker.status === "loading" ? { callId, picker: failedPicker(reason) } : now));
    }
  };

  return {
    available,
    sharing: live ? sharing : null,
    picker: shown,
    sources,
    choose: () => void load(),
    closePicker: () => set({ status: "closed" }),
    async share(source) {
      if (callId === null) return;
      try {
        await unwrap(backend.commands.shareCallScreen(scopeId, callId, source.id));
        set({ status: "closed" });
      } catch (reason) {
        set(failedPicker(reason));
      }
    },
    async stop() {
      if (callId === null) return;
      await unwrap(backend.commands.stopCallScreen(scopeId, callId)).catch(() => {});
    },
    openSettings: () => void backend.commands.openScreenAccessSettings().catch(() => false),
  };
}
