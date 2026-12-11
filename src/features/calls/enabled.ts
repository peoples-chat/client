// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls. Calls are still being tested (#508): off on this device until "Calls (experimental)" in
// Developer tools is turned on. Off, no call starts here; a call from someone else still rings and can be answered.
import { useSyncExternalStore } from "react";
import { deviceStorage, type SessionStorage } from "../../app/session";

export const callsEnabledKey = "calls.enabled";

const listeners = new Set<() => void>();

/** Whether calls are turned on on this device. Off unless turned on. */
export function callsEnabled(storage: Pick<SessionStorage, "getItem"> = deviceStorage()): boolean {
  return storage.getItem(callsEnabledKey) === "true";
}

export function setCallsEnabled(enabled: boolean, storage: SessionStorage = deviceStorage()) {
  if (enabled) storage.setItem(callsEnabledKey, "true");
  else storage.removeItem(callsEnabledKey);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another window of the app changed it.
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === callsEnabledKey) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** `callsEnabled`, kept current. */
export function useCallsEnabled(): boolean {
  return useSyncExternalStore(subscribe, () => callsEnabled());
}
