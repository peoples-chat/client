// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-ios/Conversation/ComposerShareSheets.swift (LocationPickerModel: one request at about a hundred
// metres; denied and failed are told apart)
import { describe, expect, it, vi } from "vitest";
import { currentPosition, positionTimeoutMs } from "./position";

const fix = (latitude: number, longitude: number, accuracy: number) =>
  ({ coords: { latitude, longitude, accuracy } }) as GeolocationPosition;

function geolocation(answer: (ok: PositionCallback, fail: PositionErrorCallback) => void) {
  const getCurrentPosition = vi.fn((ok: PositionCallback, fail?: PositionErrorCallback | null, _options?: PositionOptions) =>
    answer(ok, fail!),
  );
  return { getCurrentPosition, watchPosition: vi.fn(), clearWatch: vi.fn() } as unknown as Geolocation & {
    getCurrentPosition: typeof getCurrentPosition;
  };
}

describe("the device's position", () => {
  it("is asked for once, not precisely, with a time limit, and never watched", async () => {
    const system = geolocation((ok) => ok(fix(52.52, 13.4, 35.4)));
    expect(await currentPosition(system)).toEqual({
      type: "found",
      position: { latitude: 52.52, longitude: 13.4, accuracy: 35 },
    });
    expect(system.getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(system.getCurrentPosition.mock.calls[0]?.[2]).toEqual({
      enableHighAccuracy: false,
      timeout: positionTimeoutMs,
      maximumAge: 60_000,
    });
    expect(system.watchPosition).not.toHaveBeenCalled();
  });

  it("is refused when the user said no, and unavailable when there is none or it is too slow", async () => {
    const failing = (code: number) => geolocation((_, fail) => fail({ code } as GeolocationPositionError));
    expect(await currentPosition(failing(1))).toEqual({ type: "failed", reason: "denied" });
    expect(await currentPosition(failing(2))).toEqual({ type: "failed", reason: "unavailable" });
    expect(await currentPosition(failing(3))).toEqual({ type: "failed", reason: "unavailable" });
  });

  it("is unavailable where the web view has no geolocation, or it throws", async () => {
    expect(await currentPosition(undefined)).toEqual({ type: "failed", reason: "unavailable" });
    const throwing = geolocation(() => {
      throw new Error("insecure");
    });
    expect(await currentPosition(throwing)).toEqual({ type: "failed", reason: "unavailable" });
  });
});
