// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Core/AppearanceTheme.swift and whitenoise-ios/Core/AppAppearance.swift
import { useSyncExternalStore } from "react";
import type { MessageKey } from "../../i18n";

export const themes = ["system", "light", "dark"] as const;
export type Theme = (typeof themes)[number];

export const themeStorageKey = "appearance.theme";

export const themeNames: Record<Theme, MessageKey> = {
  system: "theme.system",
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

export function useTheme() {
  const theme = useSyncExternalStore(themeStore.subscribe, themeStore.theme);
  return { theme, setTheme: themeStore.setTheme };
}
