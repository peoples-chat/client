// SPDX-License-Identifier: AGPL-3.0-only
import type { RuntimeError, RuntimePhase, RuntimeState } from "../backend";
import type { FakeContext } from "./context";

export interface FakeRuntime {
  state(): RuntimeState;
  /** Moves the runtime to `phase` and tells the listeners. `error` is why it is `failed`. */
  setPhase(phase: RuntimePhase, error?: RuntimeError): void;
  /** Makes the next start fail with `error`. */
  failNextStart(error: RuntimeError): void;
  /** The failure a test asked for, once. */
  takeStartFailure(): RuntimeError | null;
}

/** It runs from the start. */
export function createFakeRuntime(emit: FakeContext["emit"]): FakeRuntime {
  let state: RuntimeState = { phase: "running", generation: 1, error: null };
  let startFailure: RuntimeError | null = null;
  return {
    state: () => state,
    setPhase(phase, error) {
      const started = state.phase === "starting" && phase === "running";
      state = { phase, generation: state.generation + (started ? 1 : 0), error: error ?? null };
      emit("runtimeStateChanged", { state });
    },
    failNextStart(error) {
      startFailure = error;
    },
    takeStartFailure() {
      const failure = startFailure;
      startFailure = null;
      return failure;
    },
  };
}
