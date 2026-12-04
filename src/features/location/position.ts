// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ComposerShareSheets.swift (LocationPickerModel: one
// request, about a hundred metres, the permission asked the first time) and whitenoise-android/…/share/LocationShare.kt
// (fetchCurrentLocation: a single current-location request, never a tracking session)
// The device's position, once, through the web view. iOS asks with NSLocationWhenInUseUsageDescription, Android with the
// location permissions in its manifest; the web view hands the request to them (wry's RustWebChromeClient on Android).

export interface Position {
  latitude: number;
  longitude: number;
  /** In metres, when the system says. */
  accuracy: number | null;
}

/** Why there is no position: the user said no, or the device has none now. */
export type PositionFailure = "denied" | "unavailable";

export type PositionResult = { type: "found"; position: Position } | { type: "failed"; reason: PositionFailure };

/** How long a fix may take. */
export const positionTimeoutMs = 20_000;
/** A fix this recent is good enough. */
const maximumAgeMs = 60_000;

/** Whether this web view can ask for a position at all. */
export const hasGeolocation = () => typeof navigator !== "undefined" && "geolocation" in navigator && !!navigator.geolocation;

/** One fix. It never rejects. */
export function currentPosition(geolocation: Geolocation | undefined = hasGeolocation() ? navigator.geolocation : undefined) {
  return new Promise<PositionResult>((resolve) => {
    if (!geolocation) {
      resolve({ type: "failed", reason: "unavailable" });
      return;
    }
    try {
      geolocation.getCurrentPosition(
        ({ coords }) =>
          resolve({
            type: "found",
            position: {
              latitude: coords.latitude,
              longitude: coords.longitude,
              accuracy: Number.isFinite(coords.accuracy) ? Math.round(coords.accuracy) : null,
            },
          }),
        // 1 is PERMISSION_DENIED; 2 and 3 are no position and too slow.
        (error) => resolve({ type: "failed", reason: error.code === 1 ? "denied" : "unavailable" }),
        // kCLLocationAccuracyHundredMeters: not the GPS's best.
        { enableHighAccuracy: false, timeout: positionTimeoutMs, maximumAge: maximumAgeMs },
      );
    } catch {
      resolve({ type: "failed", reason: "unavailable" });
    }
  });
}
