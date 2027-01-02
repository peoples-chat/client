// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/ConnectivityPolicy.swift (the loss of the interface),
// and whitenoise-ios/whitenoise-ios/whitenoise_iosApp.swift (connectivityRestored: the network's return wakes MDK), both
// decided in the core now (core/crates/domain/src/network/online.rs)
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
 * Tells the back end what the web view says of the network, at the start and at each change. The core decides the rest:
 * whether the app is offline, that the network came back, what is downloaded by itself. See docs/network.md.
 */
export function reportNetwork(backend: Backend): () => void {
  const report = () => {
    // The only failure is a back end that is gone.
    backend.commands.networkChanged(navigator.onLine).catch(() => {});
  };
  report();
  window.addEventListener("online", report);
  window.addEventListener("offline", report);
  return () => {
    window.removeEventListener("online", report);
    window.removeEventListener("offline", report);
  };
}

/** Whether the app is offline, as the core says: slow to say that the network is gone, quick to say that it is back. */
export function useOffline(): boolean {
  const { commands } = useBackend();
  const [offline, setOffline] = useState<boolean | null>(null);
  useEffect(() => {
    let current = true;
    commands.offline().then(
      (now) => {
        // What an event said meanwhile is newer.
        if (current) setOffline((known) => known ?? now);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [commands]);
  useBackendEvent("offlineChanged", (changed) => setOffline(changed.offline));
  return offline ?? false;
}
