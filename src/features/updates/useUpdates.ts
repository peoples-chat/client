// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/AppStateAppUpdates.kt
// (the update state the screens read, and the actions they call). Here the state is the back end's (docs/updates.md):
// one `updateStatus` at first, then every `updateStatusChanged`.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { UpdateStatus } from "../../backend/backend";
import { useBackend } from "../../backend/context";

export interface Updates {
  /** `null` until the back end answered. */
  status: UpdateStatus | null;
  checkNow: () => Promise<void>;
  download: () => Promise<void>;
  restart: () => Promise<void>;
  setAutomatic: (enabled: boolean) => Promise<void>;
}

/** The updater as the back end tells it, and what can be asked of it. Every caller hears the same events. */
export function useUpdates(): Updates {
  const backend = useBackend();
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  // Once an event was heard, the first answer may be older than it.
  const heard = useRef(false);

  useEffect(() => {
    let current = true;
    heard.current = false;
    const stopping = backend.listen("updateStatusChanged", ({ status: told }) => {
      if (!current) return;
      heard.current = true;
      setStatus(told);
    });
    stopping.catch(() => console.error("Could not listen to updateStatusChanged"));
    void stopping
      .then(() => backend.commands.updateStatus())
      .then((first) => {
        if (current && !heard.current) setStatus(first);
      })
      .catch(() => {});
    return () => {
      current = false;
      stopping.then(
        (stop) => stop(),
        () => {},
      );
    };
  }, [backend]);

  /** An answer is the newest status, unless an event already said more. Events follow every change anyway. */
  const take = useCallback((answer: UpdateStatus) => {
    if (!heard.current) setStatus(answer);
  }, []);

  const checkNow = useCallback(async () => take(await backend.commands.checkForUpdate()), [backend, take]);
  const download = useCallback(async () => {
    const result = await backend.commands.downloadUpdate();
    if (result.status === "ok") take(result.data);
  }, [backend, take]);
  const restart = useCallback(async () => {
    const result = await backend.commands.restartToUpdate();
    if (result.status === "ok") take(result.data);
  }, [backend, take]);
  const setAutomatic = useCallback(
    async (enabled: boolean) => {
      const result = await backend.commands.setAutomaticUpdateChecks(enabled);
      if (result.status === "ok") take(result.data);
      else throw new Error(result.error.code);
    },
    [backend, take],
  );
  return useMemo(
    () => ({ status, checkNow, download, restart, setAutomatic }),
    [status, checkNow, download, restart, setAutomatic],
  );
}
