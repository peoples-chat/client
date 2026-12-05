// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/ConnectivityPolicy.swift (the loss of the interface),
// and whitenoise-ios/whitenoise-ios/whitenoise_iosApp.swift (connectivityRestored: the network's return wakes MDK)
import { useEffect, useState } from "react";
import type { Backend } from "../backend/backend";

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
