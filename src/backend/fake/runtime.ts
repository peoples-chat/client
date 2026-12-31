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
  /** Runs `handler` each time it runs again, before the pages hear of it, as the core's own followers do. */
  onRunning(handler: () => void): void;
}

/** It runs from the start. */
export function createFakeRuntime(emit: FakeContext["emit"]): FakeRuntime {
  let state: RuntimeState = { phase: "running", generation: 1, error: null };
  let startFailure: RuntimeError | null = null;
  const running: (() => void)[] = [];
  return {
    state: () => state,
    setPhase(phase, error) {
      const started = state.phase === "starting" && phase === "running";
      const ran = state.phase !== "running" && phase === "running";
      state = { phase, generation: state.generation + (started ? 1 : 0), error: error ?? null };
      if (ran) for (const handler of running) handler();
      emit("runtimeStateChanged", { state });
    },
    failNextStart(error) {
      startFailure = error;
    },
    onRunning(handler) {
      running.push(handler);
    },
    takeStartFailure() {
      const failure = startFailure;
      startFailure = null;
      return failure;
    },
  };
}
