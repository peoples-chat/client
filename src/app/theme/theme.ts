// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Core/AppearanceTheme.swift and whitenoise-ios/Core/AppAppearance.swift,
// and whitenoise-android/.../MainActivity.kt (syncSystemBarsAndHostReadiness)
import { useSyncExternalStore } from "react";
import type { MessageKey } from "../../i18n";

export const themes = ["system", "light", "dark"] as const;
export type Theme = (typeof themes)[number];

export const themeStorageKey = "appearance.theme";

/** "system" is named after the device: "Same as the phone" or "Same as the computer" (m-appearance). */
export const themeNames: Record<Theme, MessageKey> = {
  system: "theme.same-as-computer",
  light: "theme.light",
  dark: "theme.dark",
};

/** The stored choice; anything unknown is "system". */
export function resolveTheme(stored: string | null): Theme {
  return themes.find((theme) => theme === stored) ?? "system";
}

export type ThemeStorage = Pick<Storage, "getItem" | "setItem">;

export function createThemeStore(storage: ThemeStorage, apply: (theme: Theme) => void) {
  const listeners = new Set<() => void>();
  let theme = resolveTheme(read(storage));

  function setTheme(next: Theme) {
    if (next === theme) return;
    theme = next;
    try {
      storage.setItem(themeStorageKey, next);
    } catch {
      // Storage can be full or refused; the choice then holds until the app closes.
    }
    apply(next);
    for (const listener of listeners) listener();
  }

  return {
    theme: () => theme,
    setTheme,
    /** For Erase App Data, which clears the stored preferences. */
    resetToDefaults: () => setTheme("system"),
    applyCurrent: () => apply(theme),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function read(storage: ThemeStorage): string | null {
  try {
    return storage.getItem(themeStorageKey);
  } catch {
    return null;
  }
}

/** Sets the choice on the document, so that everything in it follows, sheets and dialogs included. */
export function applyTheme(theme: Theme, root: HTMLElement = document.documentElement) {
  if (theme === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", theme);
}

/** A window without storage still has a theme, only not a remembered one. */
function deviceStorage(): ThemeStorage {
  try {
    return window.localStorage;
  } catch {
    return { getItem: () => null, setItem: () => {} };
  }
}

export const themeStore = createThemeStore(deviceStorage(), applyTheme);
themeStore.applyCurrent();

/** What the system's own parts are told; `dark` is the outcome, for Android's bars. */
export interface Appearance {
  theme: Theme;
  dark: boolean;
}

type ThemeSource = Pick<ReturnType<typeof createThemeStore>, "theme" | "subscribe">;
type DarkQuery = Pick<MediaQueryList, "matches" | "addEventListener" | "removeEventListener">;

const systemDark = (): DarkQuery | null =>
  typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;

/**
 * The choice reaches what the system draws around the page: the window's title bar on a computer; the status bar, the
 * keyboard and the privacy cover on a phone (AppAppearanceRuntime.apply in White Noise iOS, the bars in its Android
 * MainActivity). Told now, on each choice, and when the system's own theme changes. Returns the way to stop.
 */
export function reportAppearance(
  tell: (appearance: Appearance) => unknown,
  store: ThemeSource = themeStore,
  query: DarkQuery | null = systemDark(),
): () => void {
  let last = "";
  const report = () => {
    const theme = store.theme();
    const appearance = { theme, dark: theme === "dark" || (theme === "system" && (query?.matches ?? false)) };
    const key = `${appearance.theme} ${appearance.dark}`;
    if (key === last) return;
    last = key;
    tell(appearance);
  };
  report();
  const stop = store.subscribe(report);
  query?.addEventListener("change", report);
  return () => {
    stop();
    query?.removeEventListener("change", report);
  };
}

export function useTheme() {
  const theme = useSyncExternalStore(themeStore.subscribe, themeStore.theme);
  return { theme, setTheme: themeStore.setTheme };
}
