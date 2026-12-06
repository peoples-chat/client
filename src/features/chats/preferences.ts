// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/NewGroupSetupView.swift (RetentionPresetPickerView:
// the times a new chat can start with). The device's own choices about chats that need no protocol, drawn on m-privacy
// (1.8.9, "Default timer for new chats") and m-storage (1.8.10, "Keep muted chats archived"); White Noise has neither.
// Kept on the device, for every profile on it, as the other device choices are (`media.sendQuality`).
import { useSyncExternalStore } from "react";
import { deviceStorage, type SessionStorage } from "../../app/session";
import { retentionPresets } from "../groups/new/rules";

export const defaultTimerKey = "chats.defaultTimerSeconds";
export const keepMutedArchivedKey = "chats.keepMutedArchived";

type Reader = Pick<SessionStorage, "getItem">;
type Writer = Pick<SessionStorage, "setItem" | "removeItem">;

const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The time new chats and groups start with: one of the new group's presets, and off for anything else. */
export function defaultTimerSeconds(storage: Reader = deviceStorage()): number {
  const seconds = Number(storage.getItem(defaultTimerKey));
  return retentionPresets.includes(seconds) ? seconds : 0;
}

export function setDefaultTimerSeconds(seconds: number, storage: Writer = deviceStorage()) {
  if (seconds === 0 || !retentionPresets.includes(seconds)) storage.removeItem(defaultTimerKey);
  else storage.setItem(defaultTimerKey, String(seconds));
  changed();
}

export const useDefaultTimerSeconds = (): number => useSyncExternalStore(subscribe, () => defaultTimerSeconds());

/** Off unless it was turned on, as the board draws it. */
export const keepsMutedArchived = (storage: Reader = deviceStorage()): boolean =>
  storage.getItem(keepMutedArchivedKey) === "true";

export function setKeepMutedArchived(on: boolean, storage: Writer = deviceStorage()) {
  if (on) storage.setItem(keepMutedArchivedKey, "true");
  else storage.removeItem(keepMutedArchivedKey);
  changed();
}

export const useKeepMutedArchived = (): boolean => useSyncExternalStore(subscribe, () => keepsMutedArchived());
