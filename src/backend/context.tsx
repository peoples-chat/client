// SPDX-License-Identifier: AGPL-3.0-only
import { createContext, type ReactNode, useContext, useEffect } from "react";
import type { Backend } from "./backend";
import { followDeviceSettings } from "./deviceSettings";

const BackendContext = createContext<Backend | null>(null);

export function BackendProvider({ backend, children }: { backend: Backend; children: ReactNode }) {
  // The device's settings are this back end's from here on: every screen under it reads them.
  useEffect(() => void followDeviceSettings(backend.commands), [backend]);
  return <BackendContext value={backend}>{children}</BackendContext>;
}

/** For what works without a back end too, such as a component shown on its own. */
export function useOptionalBackend(): Backend | null {
  return useContext(BackendContext);
}

export function useBackend(): Backend {
  const backend = useContext(BackendContext);
  if (!backend) throw new Error("useBackend needs a BackendProvider above it");
  return backend;
}
