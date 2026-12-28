// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. The profile wall is still being built (docs/wall-plan.md): off on this device until
// "Profile wall (experimental)" in Developer tools is turned on.
import { useSyncExternalStore } from "react";
import { deviceStorage, type SessionStorage } from "../../app/session";

export const wallEnabledKey = "wall.enabled";

const listeners = new Set<() => void>();

/** Whether the profile wall is turned on on this device. Off unless turned on. */
export function wallEnabled(storage: Pick<SessionStorage, "getItem"> = deviceStorage()): boolean {
  return storage.getItem(wallEnabledKey) === "true";
}

export function setWallEnabled(enabled: boolean, storage: SessionStorage = deviceStorage()) {
  if (enabled) storage.setItem(wallEnabledKey, "true");
  else storage.removeItem(wallEnabledKey);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another window of the app changed it.
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === wallEnabledKey) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** `wallEnabled`, kept current. */
export function useWallEnabled(): boolean {
  return useSyncExternalStore(subscribe, () => wallEnabled());
}
