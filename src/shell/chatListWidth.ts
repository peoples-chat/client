// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/ChatListWidthPolicy.swift and the drawer's width in
// whitenoise-mac/whitenoise-mac/Core/WorkspaceState+Navigation.swift
// A full row from 250 to 300 px, or an avatar-only column of 84; nothing in between, where names would be cut off.
import { deviceStorage, type SessionStorage } from "../app/deviceStorage";

export const collapsedWidth = 84;
export const minimumExpandedWidth = 250;
export const maximumWidth = 300;
export const defaultWidth = maximumWidth;
/** A drag across it collapses, and across it again expands: where one lets go is where it snapped. */
export const collapseThreshold = (collapsedWidth + minimumExpandedWidth) / 2;
export const stepIncrement = 20;

export type Step = "narrower" | "wider";

/** The allowed width for a dragged one. A list with no avatar-only form does not collapse. */
export function resolveWidth(proposed: number, allowsCollapse = true): number {
  if (!Number.isFinite(proposed)) return defaultWidth;
  if (allowsCollapse && proposed < collapseThreshold) return collapsedWidth;
  return Math.min(Math.max(proposed, minimumExpandedWidth), maximumWidth);
}

export const isCollapsed = (width: number) => width < minimumExpandedWidth;

/** The next allowed width for a key press. The narrowest full row steps to the avatars, and they back to it. */
export function steppedWidth(from: number, step: Step, allowsCollapse = true): number {
  if (!Number.isFinite(from)) return defaultWidth;
  if (step === "wider") return isCollapsed(from) ? minimumExpandedWidth : Math.min(maximumWidth, from + stepIncrement);
  if (isCollapsed(from)) return collapsedWidth;
  if (from <= minimumExpandedWidth) return allowsCollapse ? collapsedWidth : minimumExpandedWidth;
  return Math.max(minimumExpandedWidth, from - stepIncrement);
}

/** A width kept from before. None is "never resized", not zero. */
export function restoredWidth(stored: string | null): number {
  return stored === null || stored.trim() === "" ? defaultWidth : resolveWidth(Number(stored));
}

/** What to draw for the chosen width: a list without an avatar-only form is wider, and the choice stays. */
export const drawnWidth = (chosen: number, allowsCollapse: boolean) =>
  allowsCollapse ? chosen : Math.max(chosen, minimumExpandedWidth);

export const chatListWidthKey = "layout.chatListWidth";

/** The chosen width: a preference of this device. */
export function createChatListWidth(storage: SessionStorage = deviceStorage()) {
  let width = restoredWidth(storage.getItem(chatListWidthKey));
  const listeners = new Set<() => void>();
  return {
    width: () => width,
    set(next: number) {
      if (next === width) return;
      width = next;
      storage.setItem(chatListWidthKey, String(next));
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
