// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/MarkdownTimestampRefresh.swift (formatNotifications)
// How this device writes moments. The web says nothing when the time zone or the clock of 12 or 24 hours changes, so it is
// looked at when the app is shown or comes to the front.

export interface Device {
  language: string;
  timeZone: string;
  hourCycle: string | undefined;
}

function read(): Device {
  const { language } = navigator;
  const { timeZone, hourCycle } = new Intl.DateTimeFormat(language || undefined, { hour: "numeric" }).resolvedOptions();
  return { language, timeZone, hourCycle };
}

const listeners = new Set<() => void>();
let device = read();

function check() {
  if (document.visibilityState === "hidden") return;
  const next = read();
  const same =
    next.language === device.language && next.timeZone === device.timeZone && next.hourCycle === device.hourCycle;
  if (same) return;
  device = next;
  for (const listener of [...listeners]) listener();
}

/** The same object until something changes. */
export const currentDevice = (): Device => device;

export function subscribeDevice(listener: () => void) {
  if (listeners.size === 0) {
    check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    window.addEventListener("languagechange", check);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    document.removeEventListener("visibilitychange", check);
    window.removeEventListener("focus", check);
    window.removeEventListener("languagechange", check);
  };
}
