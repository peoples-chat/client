// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. Whether the page a thing hangs on is a dark one: the dark theme, or the radio's.
import { useLayoutEffect, useState } from "react";

const radio = '.shell[data-radio], .main > .pane-header[data-tone="radio"]';
export const onRadio = () => document.querySelector(radio) !== null;

export function isNight(element: Element): boolean {
  return getComputedStyle(element).colorScheme.includes("dark") || onRadio();
}

export function useNight(element: HTMLElement | null): boolean {
  const [night, setNight] = useState(false);
  useLayoutEffect(() => {
    if (!element) return;
    const look = () => setNight(isNight(element));
    look();
    const dark = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
    dark?.addEventListener("change", look);
    // The theme on the page itself, and the radio on the shell in it.
    const watch = new MutationObserver(look);
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const shell = document.querySelector(".shell");
    if (shell) watch.observe(shell, { attributes: true, attributeFilter: ["data-radio"] });
    return () => {
      dark?.removeEventListener("change", look);
      watch.disconnect();
    };
  }, [element]);
  return night;
}
