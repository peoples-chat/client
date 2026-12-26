// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/AppFontScale.kt and
// whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/AppStateChatAppearance.kt (the own bubble's colour).
// Layout: m-appearance. The chat colour is one of the design's five swatches, not White Noise's free colour picker; the
// text size is the design's five steps, multiplied with the system's text size as White Noise's font scale is.
import { useSyncExternalStore } from "react";

export const chatColours = ["moss", "petrol", "plum", "honey", "graphite"] as const;
export type ChatColour = (typeof chatColours)[number];
export const chatColourKey = "appearance.chat-colour";

/** The text size steps, smallest first. The middle one is the design's size; the system's own setting is applied too. */
export const textSizes = [1, 2, 3, 4, 5] as const;
export type TextSize = (typeof textSizes)[number];
export const textSizeKey = "appearance.text-size";
export const defaultTextSize: TextSize = 3;
/** White Noise's Small, Default, Large and Extra large (AppFontScale), with one step between Small and Default. */
export const textScale: Record<TextSize, number> = { 1: 0.85, 2: 0.92, 3: 1, 4: 1.15, 5: 1.3 };

/** Anything unknown is "moss", the default, which follows the chat: plum between two, green in a group. The name is what is stored. */
export const resolveChatColour = (stored: string | null): ChatColour =>
  chatColours.find((colour) => colour === stored) ?? "moss";

/** Anything unknown is the middle step. */
export const resolveTextSize = (stored: string | null): TextSize =>
  textSizes.find((size) => String(size) === stored) ?? defaultTextSize;

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

function createPreference<T>(
  key: string,
  storage: Storage,
  resolve: (stored: string | null) => T,
  fallback: T,
  apply: (value: T) => void,
) {
  const listeners = new Set<() => void>();
  let value = resolve(read(storage, key));

  function set(next: T) {
    if (next === value) return;
    value = next;
    try {
      storage.setItem(key, String(next));
    } catch {
      // Storage can be full or refused; the choice then holds until the app closes.
    }
    apply(next);
    for (const listener of [...listeners]) listener();
  }

  return {
    get: () => value,
    set,
    /** For Erase App Data, which clears the stored preferences. */
    reset: () => set(fallback),
    applyCurrent: () => apply(value),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function read(storage: Storage, key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

/** On the document, so that every own bubble follows, in the timeline, the search and the sheets. */
export function applyChatColour(colour: ChatColour, root: HTMLElement = document.documentElement) {
  if (colour === "moss") root.removeAttribute("data-chat-colour");
  else root.setAttribute("data-chat-colour", colour);
}

/**
 * The step multiplies --rem (tokens.css), which is already the system's text size: the browser's setting, Dynamic Type on
 * iOS, and Android's font scale where its web view applies it as text zoom. So the outcome is system × app, as in White
 * Noise.
 */
export function applyTextSize(size: TextSize, root: HTMLElement = document.documentElement) {
  if (size === defaultTextSize) root.style.removeProperty("--text-scale");
  else root.style.setProperty("--text-scale", String(textScale[size]));
}

function deviceStorage(): Storage {
  try {
    return window.localStorage;
  } catch {
    return { getItem: () => null, setItem: () => {} };
  }
}

export const createChatColourStore = (storage: Storage, apply: (colour: ChatColour) => void) =>
  createPreference(chatColourKey, storage, resolveChatColour, "moss" as ChatColour, apply);
export const createTextSizeStore = (storage: Storage, apply: (size: TextSize) => void) =>
  createPreference(textSizeKey, storage, resolveTextSize, defaultTextSize, apply);

export const chatColourStore = createChatColourStore(deviceStorage(), (colour) => applyChatColour(colour));
export const textSizeStore = createTextSizeStore(deviceStorage(), (size) => applyTextSize(size));
chatColourStore.applyCurrent();
textSizeStore.applyCurrent();

export function useChatColour() {
  return { chatColour: useSyncExternalStore(chatColourStore.subscribe, chatColourStore.get), setChatColour: chatColourStore.set };
}

export function useTextSize() {
  return { textSize: useSyncExternalStore(textSizeStore.subscribe, textSizeStore.get), setTextSize: textSizeStore.set };
}
