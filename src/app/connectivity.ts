// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/ConnectivityPolicy.swift (the loss of the interface),
// and whitenoise-ios/whitenoise-ios/whitenoise_iosApp.swift (connectivityRestored: the network's return wakes MDK)
import { useEffect, useState } from "react";
import type { Backend, RuntimeState } from "../backend/backend";
import { useBackend } from "../backend/context";
import { useBackendEvent } from "../backend/hooks";

/**
 * The one band at the top of the app (#409), the first that is true: no internet with a radio on, no internet, the runtime
 * starting again. `null`: none.
 */
export type Band = "radio" | "offline" | "connecting";

export function bandOf({ offline, radio, connecting }: { offline: boolean; radio: boolean; connecting: boolean }): Band | null {
  if (offline) return radio ? "radio" : "offline";
  return connecting ? "connecting" : null;
}

/**
 * While the runtime starts again: what a chat's header says "Connecting…" about
 * (whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift, ConversationChromePresentation), and the band does.
 */
export function useRuntimeStarting(): boolean {
  const { commands } = useBackend();
  const [phase, setPhase] = useState<RuntimeState["phase"] | null>(null);
  useEffect(() => {
    let current = true;
    commands.runtimeState().then(
      (state) => {
        // What an event said meanwhile is newer.
        if (current) setPhase((known) => known ?? state.phase);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [commands]);
  useBackendEvent("runtimeStateChanged", ({ state }) => setPhase(state.phase));
  return phase === "starting";
}

/**
 * Tells the back end each time the network comes back, so that what was sent offline goes now and the accounts are
 * caught up. Not at the start: the runtime's own start catches up. See docs/network.md.
 */
export function reportNetworkReturns(backend: Backend): () => void {
  const back = () => {
    // The only failure is a back end that is gone.
    backend.commands.connectivityRestored().catch(() => {});
  };
  window.addEventListener("online", back);
  return () => window.removeEventListener("online", back);
}

/** Wi-Fi roaming and waking up drop the network for a moment; none of that is being offline. */
export const interfaceLossGraceMs = 3000;

/** Slow to say that the network is gone, quick to say that it is back. */
export function useOffline(): boolean {
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const lost = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setOffline(true), interfaceLossGraceMs);
    };
    const back = () => {
      clearTimeout(timer);
      setOffline(false);
    };
    if (!navigator.onLine) lost();
    window.addEventListener("offline", lost);
    window.addEventListener("online", back);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("offline", lost);
      window.removeEventListener("online", back);
    };
  }, []);
  return offline;
}
