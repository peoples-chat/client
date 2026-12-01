// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/ConnectivityPolicy.swift (the loss of the interface)
import { useEffect, useState } from "react";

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
