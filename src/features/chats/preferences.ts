// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/NewGroupSetupView.swift (RetentionPresetPickerView:
// the times a new chat can start with). The device's own choices about chats that need no protocol, drawn on m-privacy
// (1.8.9, "Default timer for new chats") and m-storage (1.8.10, "Keep muted chats archived"); White Noise has neither.
// Kept on the device, for every profile on it, by the core (src/backend/deviceSettings.ts), which also refuses a time
// that is none of the presets.
import { changeDeviceSettings, deviceSettings, useDeviceSettings } from "../../backend/deviceSettings";
import { retentionPresets } from "../groups/new/rules";

/** The time new chats and groups start with: one of the new group's presets, or off. */
export const defaultTimerSeconds = (): number => deviceSettings().defaultTimerSeconds;

/** Anything but a preset is off, as the picker offers nothing else. */
export const setDefaultTimerSeconds = (seconds: number) =>
  void changeDeviceSettings({ defaultTimerSeconds: retentionPresets.includes(seconds) ? seconds : 0 });

export const useDefaultTimerSeconds = (): number => useDeviceSettings().defaultTimerSeconds;

/** Off unless it was turned on, as the board draws it. */
export const keepsMutedArchived = (): boolean => deviceSettings().keepMutedArchived;

export const setKeepMutedArchived = (on: boolean) => void changeDeviceSettings({ keepMutedArchived: on });

export const useKeepMutedArchived = (): boolean => useDeviceSettings().keepMutedArchived;
