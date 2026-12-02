// SPDX-License-Identifier: AGPL-3.0-only
// Whether the app runs on a phone, and on which.
import { useEffect, useState } from "react";
import type { Backend, PhoneSystem } from "../../backend/backend";
import { useBackend } from "../../backend/context";

const systems = new WeakMap<Backend, PhoneSystem | null>();

/** The phone's system; `null` on a computer, and until it is known. */
export function usePhoneSystem(): PhoneSystem | null {
  const backend = useBackend();
  const [, setKnown] = useState(systems.has(backend));
  useEffect(() => {
    if (systems.has(backend)) return;
    let current = true;
    backend.commands.phoneSystem().then(
      (system) => {
        systems.set(backend, system);
        if (current) setKnown(true);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [backend]);
  return systems.get(backend) ?? null;
}
