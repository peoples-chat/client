// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls. Calls are still being tested (#508): off on this device until "Calls (experimental)" in
// Developer tools is turned on. Off, no call starts here; a call from someone else still rings and can be answered.
// The core keeps the choice (src/backend/deviceSettings.ts).
import { changeDeviceSettings, deviceSettings, useDeviceSettings } from "../../backend/deviceSettings";

/** Whether calls are turned on on this device. Off unless turned on. */
export const callsEnabled = (): boolean => deviceSettings().callsEnabled;

export const setCallsEnabled = (enabled: boolean) => void changeDeviceSettings({ callsEnabled: enabled });

/** `callsEnabled`, kept current. */
export const useCallsEnabled = (): boolean => useDeviceSettings().callsEnabled;
