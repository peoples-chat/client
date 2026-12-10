// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: whether the app runs on a computer, for the first screen of #413 (UI spec U11), which shows the
// code to link on a computer and today's Welcome on a phone. A computer is a desktop build, at any window width.
import { useEffect, useState } from "react";
import type { Backend } from "../../../backend/backend";
import { useBackend } from "../../../backend/context";

const known = new WeakMap<Backend, boolean>();

/** `true` on a computer, `false` on a phone, `undefined` until the back end said which. */
export function useComputer(): boolean | undefined {
  const backend = useBackend();
  const [, setKnown] = useState(known.has(backend));
  useEffect(() => {
    if (known.has(backend)) return;
    let current = true;
    backend.commands.desktopSystem().then(
      (system) => {
        known.set(backend, system !== null);
        if (current) setKnown(true);
      },
      // Not known: a phone's Welcome, which opens nothing on a relay.
      () => {
        known.set(backend, false);
        if (current) setKnown(true);
      },
    );
    return () => {
      current = false;
    };
  }, [backend]);
  return known.get(backend);
}
