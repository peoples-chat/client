// SPDX-License-Identifier: AGPL-3.0-only
// The back end in components.
import { useCallback, useEffect, useRef, useState } from "react";
import type { EventName, EventPayload } from "./backend";
import { useBackend } from "./context";

export type Loadable<Data> =
  | { status: "loading" }
  | { status: "ready"; data: Data }
  /** Show `userFacingError(error)`. */
  | { status: "failed"; error: unknown };

/**
 * Data from the back end: `useLoad(useCallback(() => unwrap(backend.commands.x(id)), [backend, id]))`. Another `load` or
 * `reload()` starts again; what an earlier one still answers is ignored.
 */
export function useLoad<Data>(load: () => Promise<Data>): { state: Loadable<Data>; reload: () => void } {
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<{ load: typeof load; attempt: number; state: Loadable<Data> } | null>(null);

  useEffect(() => {
    let current = true;
    const settle = (state: Loadable<Data>) => {
      if (current) setSettled({ load, attempt, state });
    };
    load().then(
      (data) => settle({ status: "ready", data }),
      (error: unknown) => settle({ status: "failed", error }),
    );
    return () => {
      current = false;
    };
  }, [load, attempt]);

  // An answer to an earlier question is not the state of this one, not even for one frame.
  const state: Loadable<Data> =
    settled?.load === load && settled.attempt === attempt ? settled.state : { status: "loading" };
  return { state, reload: useCallback(() => setAttempt((count) => count + 1), []) };
}

/** Runs `handler` for every event of that name while the component is shown. */
export function useBackendEvent<Name extends EventName>(name: Name, handler: (payload: EventPayload<Name>) => void) {
  const backend = useBackend();
  const latest = useRef(handler);
  useEffect(() => {
    latest.current = handler;
  }, [handler]);

  useEffect(() => {
    let current = true;
    // `listen` takes a moment: the component can be gone before it answers.
    const stopping = backend.listen(name, (payload) => {
      if (current) latest.current(payload);
    });
    stopping.catch(() => console.error(`Could not listen to ${name}`));
    return () => {
      current = false;
      stopping.then(
        (stop) => stop(),
        () => {},
      );
    };
  }, [backend, name]);
}
