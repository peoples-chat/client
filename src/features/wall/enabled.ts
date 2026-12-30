// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. The profile wall is still being built (docs/wall-plan.md): off on this device until
// "Profile wall (experimental)" in Developer tools is turned on. Kept on the device by the core
// (src/backend/deviceSettings.ts).
import { changeDeviceSettings, deviceSettings, useDeviceSettings } from "../../backend/deviceSettings";

/** Whether the profile wall is turned on on this device. Off unless turned on. */
export const wallEnabled = (): boolean => deviceSettings().wallEnabled;

export const setWallEnabled = (enabled: boolean) => void changeDeviceSettings({ wallEnabled: enabled });

/** `wallEnabled`, kept current. */
export const useWallEnabled = (): boolean => useDeviceSettings().wallEnabled;
