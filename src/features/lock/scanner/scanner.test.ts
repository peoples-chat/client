// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/QRScannerFailureTests.swift; the rules of the reader are
// those of Profile/QRScannerView.swift.
import jsQR from "jsqr";
import { describe, expect, it, vi } from "vitest";
import type { CameraAccess } from "../../../backend/backend";
import { qrModules, quietZone } from "../../profile/qrCode";
import { closeCamera, openCamera, openFailure, preflight, recoveryOf, watchCamera } from "./camera";
import { codesIn, frameSize } from "./frames";
import { createReader } from "./reader";

function setUp() {
  const onScan = vi.fn();
  const onInvalid = vi.fn();
  const onInvalidCleared = vi.fn();
  const reader = createReader({ validate: (payload) => payload.startsWith("good"), onScan, onInvalid, onInvalidCleared });
  return { reader, onScan, onInvalid, onInvalidCleared };
}

describe("the reader", () => {
  it("answers once for a good code", () => {
    const { reader, onScan } = setUp();
    reader.receiveFrame(["good"], 0);
    reader.receiveFrame(["good"], 200);
    reader.receiveFrame(["good 2"], 400);
    expect(onScan.mock.calls).toEqual([["good"]]);
  });

  it("finds the good code among others", () => {
    const { reader, onScan, onInvalid } = setUp();
    reader.receiveFrame(["bad", "good"], 0);
    expect(onScan).toHaveBeenCalledWith("good");
    expect(onInvalid).not.toHaveBeenCalled();
  });

  it("says once that codes are wrong, and goes on", () => {
    const { reader, onScan, onInvalid } = setUp();
    reader.receiveFrame(["bad"], 0);
    reader.receiveFrame(["bad"], 200);
    reader.receiveFrame(["worse"], 400);
    expect(onInvalid).toHaveBeenCalledTimes(1);
    reader.receiveFrame(["good"], 600);
    expect(onScan).toHaveBeenCalledTimes(1);
  });

  it("takes the hint back when the wrong code has been away for a second", () => {
    const { reader, onInvalid, onInvalidCleared } = setUp();
    reader.receiveFrame(["bad"], 0);
    reader.receiveFrame([], 200);
    reader.receiveFrame([], 1100);
    expect(onInvalidCleared).not.toHaveBeenCalled();
    reader.receiveFrame([], 1200);
    expect(onInvalidCleared).toHaveBeenCalledTimes(1);
    reader.receiveFrame(["bad"], 1400);
    expect(onInvalid).toHaveBeenCalledTimes(2);
  });

  it("keeps the hint while the wrong code comes and goes", () => {
    const { reader, onInvalidCleared } = setUp();
    reader.receiveFrame(["bad"], 0);
    reader.receiveFrame([], 200);
    reader.receiveFrame(["bad"], 1000);
    reader.receiveFrame([], 1200);
    reader.receiveFrame([], 2100);
    expect(onInvalidCleared).not.toHaveBeenCalled();
  });

  it("reads nothing while what was scanned is shown", () => {
    const { reader, onScan } = setUp();
    reader.receiveFrame(["good"], 0);
    reader.setEnabled(false, 100);
    reader.receiveFrame(["good 2"], 5000);
    expect(onScan).toHaveBeenCalledTimes(1);
  });

  it("lets the same code wait a second after that, and another one not", () => {
    const { reader, onScan } = setUp();
    reader.receiveFrame(["good"], 0);
    reader.setEnabled(false, 100);
    reader.setEnabled(true, 9000);
    reader.receiveFrame(["good"], 9200);
    reader.receiveFrame(["good"], 9900);
    expect(onScan).toHaveBeenCalledTimes(1);
    reader.receiveFrame(["good"], 10_000);
    expect(onScan).toHaveBeenCalledTimes(2);
    reader.setEnabled(false, 10_100);
    reader.setEnabled(true, 10_200);
    reader.receiveFrame(["good 2"], 10_300);
    expect(onScan).toHaveBeenLastCalledWith("good 2");
  });

  it("ignores a frame from before it was turned on", () => {
    const { reader, onScan } = setUp();
    reader.setEnabled(false, 100);
    reader.setEnabled(true, 1000);
    reader.receiveFrame(["good"], 900);
    expect(onScan).not.toHaveBeenCalled();
  });
});

describe("a camera that cannot be used", () => {
  it.each([true, false])("is refused, and leads to the settings, whether one is found (%s) or not", (hasCamera) => {
    expect(preflight("denied", hasCamera)).toBe("denied");
    expect(recoveryOf.denied).toBe("settings");
  });

  it.each([true, false])("is restricted, and leads nowhere, whether one is found (%s) or not", (hasCamera) => {
    expect(preflight("restricted", hasCamera)).toBe("restricted");
    expect(recoveryOf.restricted).toBe("none");
  });

  it.each<CameraAccess>(["granted", "notDetermined"])("is not there, which trying again does not change (%s)", (access) => {
    expect(preflight(access, false)).toBe("noCamera");
    expect(recoveryOf.noCamera).toBe("none");
    expect(preflight(access, true)).toBeNull();
  });

  it.each([
    ["NotAllowedError", "denied", "denied"],
    ["NotAllowedError", "notDetermined", "denied"],
    ["NotAllowedError", "restricted", "restricted"],
    ["NotFoundError", "granted", "noCamera"],
    ["OverconstrainedError", "granted", "noCamera"],
    ["NotReadableError", "granted", "cameraInUse"],
    ["AbortError", "granted", "cameraInUse"],
    ["TypeError", "granted", "configurationFailed"],
  ] as const)("%s with access %s is %s", (name, access, failure) => {
    expect(openFailure(new DOMException("secret", name), access)).toBe(failure);
  });

  it("is configurationFailed for anything else that is thrown", () => {
    expect(openFailure("text", "granted")).toBe("configurationFailed");
  });

  it.each(["configurationFailed", "cameraInUse", "interrupted"] as const)("%s can be tried again", (failure) => {
    expect(recoveryOf[failure]).toBe("retry");
  });
});

describe("opening the camera", () => {
  const stream = () => {
    const track = Object.assign(new EventTarget(), { stop: vi.fn() });
    return { track, media: { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream };
  };

  it("asks for the one at the back, without sound", async () => {
    const { media } = stream();
    const getUserMedia = vi.fn(async (_: MediaStreamConstraints | undefined) => media);
    expect(await openCamera({ access: async () => "notDetermined", devices: { getUserMedia } })).toBe(media);
    expect(getUserMedia.mock.calls[0]?.[0]).toMatchObject({ audio: false, video: { facingMode: { ideal: "environment" } } });
  });

  it("does not ask what was already refused", async () => {
    const getUserMedia = vi.fn();
    const opened = openCamera({ access: async () => "denied", devices: { getUserMedia } });
    await expect(opened).rejects.toMatchObject({ failure: "denied" });
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("finds out from the system why it was refused", async () => {
    const answers: CameraAccess[] = ["notDetermined", "restricted"];
    const getUserMedia = () => Promise.reject(new DOMException("", "NotAllowedError"));
    const opened = openCamera({ access: async () => answers.shift() ?? "granted", devices: { getUserMedia } });
    await expect(opened).rejects.toMatchObject({ failure: "restricted" });
  });

  it("goes on when the system does not answer", async () => {
    const { media } = stream();
    const opened = openCamera({ access: () => Promise.reject(new Error()), devices: { getUserMedia: async () => media } });
    expect(await opened).toBe(media);
  });

  it.each(["ended", "mute"])("is told when the system takes it away (%s)", (event) => {
    const { track, media } = stream();
    const onInterrupted = vi.fn();
    const stop = watchCamera(media, onInterrupted);
    track.dispatchEvent(new Event(event));
    stop();
    track.dispatchEvent(new Event(event));
    expect(onInterrupted).toHaveBeenCalledTimes(1);
  });

  it("is closed with all its tracks", () => {
    const { track, media } = stream();
    closeCamera(media);
    expect(track.stop).toHaveBeenCalledTimes(1);
  });
});

describe("a picture", () => {
  it("is made smaller, never larger", () => {
    expect(frameSize(1280, 720)).toEqual({ width: 800, height: 450 });
    expect(frameSize(720, 1280)).toEqual({ width: 450, height: 800 });
    expect(frameSize(640, 480)).toEqual({ width: 640, height: 480 });
  });

  it("with this app's own code is read", () => {
    const text = "marmot://profile/npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg";
    const grid = qrModules(text) ?? [];
    const scale = 6;
    const width = (grid.length + 2 * quietZone) * scale;
    const data = new Uint8ClampedArray(width * width * 4).fill(255);
    const module = (pixel: number) => Math.floor(pixel / scale) - quietZone;
    for (let y = 0; y < width; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (grid[module(y)]?.[module(x)]) data.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
      }
    }
    expect(codesIn(jsQR, { data, width, height: width })).toEqual([text]);
  });

  it("without a code has none", () => {
    const data = new Uint8ClampedArray(100 * 100 * 4).fill(255);
    expect(codesIn(jsQR, { data, width: 100, height: 100 })).toEqual([]);
  });
});
