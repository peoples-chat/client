// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise has no radio. The sheet of paper that slides over the app when the radio takes over from the
// internet, for the whole app or for the open chat alone, and when the internet is back. What is under it changes once it is
// covered: until then it shows what it showed.
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { useOffline } from "../../app/connectivity";
import type { ChatReachView } from "../../backend/backend";
import { radioConnected, useRadioLive } from "./live";

/** When the sheet covers everything, and when it is gone (radio.css, radio-sweep). */
export const coveredMs = 560;
export const sweptMs = 1300;

const listeners = new Set<() => void>();
/** Goes up with every change below, so that whoever listens draws again. */
let version = 0;
/** Whether a shell is there to draw the sheet: without one nothing is held back. */
let drawn = false;
/** No internet and a radio that is connected: as it is, and as the app shows it. */
let network = false;
let night = false;
let nightShown = false;
let radioOn = false;
/** The open chat goes by radio, as it is shown, and as it is once covered. */
let chatDark = false;
let chatNext: boolean | null = null;
let sheet: { to: "night" | "day"; key: number } | null = null;
let rising = false;
/** How often everything was covered: what changed before may be shown after. */
let covers = 0;
let timers: ReturnType<typeof setTimeout>[] = [];

const changed = () => {
  version++;
  for (const listener of [...listeners]) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const useVersion = () => useSyncExternalStore(subscribe, () => version);

/** The network returns before the relays do: the app stays dark as long as the open chat goes by radio. */
const nightNow = () => network || (nightShown && chatDark && radioOn);

const cover = () => {
  rising = false;
  if (chatNext !== null) chatDark = chatNext;
  chatNext = null;
  night = nightNow();
  nightShown = night;
  covers++;
  changed();
};

/** Nobody sees it slide in a window that is hidden, where the timers are slow besides. */
const still = () =>
  !drawn || document.hidden || typeof matchMedia !== "function" || matchMedia("(prefers-reduced-motion: reduce)").matches;

function slide(to: "night" | "day") {
  if (rising) return;
  if (still()) return cover();
  timers.forEach(clearTimeout);
  rising = true;
  sheet = { to, key: covers };
  timers = [
    setTimeout(cover, coveredMs),
    setTimeout(() => {
      sheet = null;
      changed();
    }, sweptMs),
  ];
  changed();
}

/** The network is gone, but the app does not say so yet (connectivity.ts): the open chat waits, and all goes dark at once. */
const undecided = () => drawn && radioOn && !night && !navigator.onLine;

/** Whether the app is at night: no internet, and a radio that carries messages instead. */
export function useRadioNight(): boolean {
  const offline = useOffline();
  const now = radioConnected(useRadioLive()) && offline;
  useVersion();
  return drawn ? nightShown : now;
}

/** For the shell alone: follows the network, and says which sheet slides now. */
export function useVeil(): { to: "night" | "day"; key: number } | null {
  const offline = useOffline();
  const connected = radioConnected(useRadioLive());
  const now = connected && offline;
  const seen = useVersion();
  const first = useRef(now);
  useLayoutEffect(() => {
    drawn = true;
    network = night = nightShown = first.current;
    changed();
    return () => {
      drawn = rising = network = night = nightShown = chatDark = false;
      chatNext = null;
      sheet = null;
      timers.forEach(clearTimeout);
    };
  }, []);
  useLayoutEffect(() => {
    radioOn = connected;
    network = now;
    night = nightNow();
    if (night !== nightShown) slide(night ? "night" : "day");
  }, [connected, now, seen]);
  useEffect(() => {
    // The network came back before it was missed.
    window.addEventListener("online", changed);
    return () => window.removeEventListener("online", changed);
  }, []);
  return sheet;
}

/**
 * What a chat shows of its radio, as it was until the sheet covers it. The open chat has the sheet slide when it starts or
 * stops going by radio; not when it opens, nor while its reach is still unknown.
 */
export function useUnderVeil<Value extends { reach: ChatReachView | null }>(id: string, value: Value, open: boolean): Value {
  useVersion();
  const dark = value.reach?.reach === "radio";
  const last = useRef({ id, value, covers });
  const before = last.current.id === id ? last.current : null;
  const flips = open && before?.value.reach != null && value.reach !== null && dark !== (before.value.reach.reach === "radio");
  const held = before !== null && (rising || undecided() || (flips && before.covers === covers));
  useLayoutEffect(() => {
    if (!held) last.current = { id, value, covers };
    else if (flips && !undecided()) {
      chatNext = dark;
      if (!rising) slide(dark ? "night" : "day");
    }
    if (open) {
      const was = chatDark;
      chatDark = last.current.value.reach?.reach === "radio";
      if (was && !chatDark) changed();
    }
  });
  useEffect(() => {
    if (!open) return;
    return () => {
      const was = chatDark;
      chatDark = false;
      if (was) changed();
    };
  }, [open]);
  return held ? before.value : value;
}
