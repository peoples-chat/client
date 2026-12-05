// SPDX-License-Identifier: AGPL-3.0-only
// The video of a call (#998) over the fake back end: the camera opens with the switch, its pictures go to the back end
// once the call is connected, the other side's come back and go when its camera goes off, and phones switch cameras.
import { act, cleanup, renderHook } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, FAKE_ANSWER_MS, FAKE_CONNECT_MS, type FakeBackend, fakePeople } from "../../backend/fake";
import { FAKE_PICTURES_PER_SECOND } from "../../backend/fake/areas/calls";
import { callCameraMessage, hasTwoCameras, pictureSize } from "./camera";
import { useCall } from "./useCall";
import { PICTURE_STALE_MS, useCallVideo } from "./useCallVideo";

vi.mock("./camera", async (actual) => ({
  ...(await actual<typeof import("./camera")>()),
  // jsdom draws nothing: every picture of the camera is this one.
  takePicture: () => "/9j/camera",
}));

interface FakeTrack {
  kind: "video";
  facing: string;
  stopped: boolean;
  stop(): void;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(): void;
  end(): void;
}

function fakeStream(facing: string) {
  const listeners: (() => void)[] = [];
  const track: FakeTrack = {
    kind: "video",
    facing,
    stopped: false,
    stop: () => void (track.stopped = true),
    addEventListener: (type, listener) => void (type === "ended" && listeners.push(listener)),
    removeEventListener: () => {},
    end: () => listeners.forEach((listener) => listener()),
  };
  return { track, stream: { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream };
}

let opened: FakeTrack[] = [];
let refusal: DOMException | null = null;
let cameras = 2;
const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
  if (refusal) throw refusal;
  const facing = ((constraints.video as MediaTrackConstraints).facingMode as { ideal: string }).ideal;
  const { track, stream } = fakeStream(facing);
  opened.push(track);
  return stream;
});

beforeEach(() => {
  vi.useFakeTimers();
  opened = [];
  refusal = null;
  cameras = 2;
  getUserMedia.mockClear();
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia,
      enumerateDevices: async () => Array.from({ length: cameras }, () => ({ kind: "videoinput" })),
    },
  });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const settle = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

async function scope(backend: FakeBackend) {
  const opened = await backend.commands.activateAccountScope(fakePeople[0]?.accountIdHex ?? "");
  if (opened.status !== "ok") throw new Error("no scope");
  return opened.data.scopeId;
}

/** The call and its video, as the call screen has them: `camera` is the switch, which a failure turns off. */
function render(backend: FakeBackend, scopeId: string, camera: boolean) {
  const wrapper = ({ children }: { children: ReactNode }) => <BackendProvider backend={backend}>{children}</BackendProvider>;
  return renderHook(
    () => {
      const call = useCall(scopeId);
      const [on, setOn] = useState(camera);
      const video = useCallVideo(scopeId, call.machine, on, () => setOn(false));
      return { call, video, on, setOn };
    },
    { wrapper },
  );
}

const cameraCalls = (backend: FakeBackend) => backend.calls("setCallCamera").map(([, , on]) => on);

describe("this device's camera", () => {
  it("opens facing the user with the switch, and its pictures go once the call is connected", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId, true);
    await settle();
    // No call: no camera.
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(result.current.video.local).toBeNull();

    const callId = backend.calling.play("video") ?? "";
    await settle();
    expect(result.current.call.machine.phase).toBe("ringingOut");
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(getUserMedia.mock.calls[0]?.[0]).toMatchObject({ audio: false, video: { facingMode: { ideal: "user" } } });
    expect(result.current.video.local).not.toBeNull();
    expect(result.current.video.facing).toBe("user");
    expect(backend.calling.isCameraOn(callId)).toBe(true);
    expect(cameraCalls(backend)).toEqual([true]);
    // While it rings nothing is sent: the preview only.
    expect(backend.calls("sendCallPicture")).toEqual([]);

    await settle(FAKE_ANSWER_MS + FAKE_CONNECT_MS);
    expect(result.current.call.machine.phase).toBe("connected");
    await settle(1_000);
    const sent = backend.calls("sendCallPicture");
    expect(sent.length).toBeGreaterThanOrEqual(FAKE_PICTURES_PER_SECOND - 2);
    expect(sent.length).toBeLessThanOrEqual(FAKE_PICTURES_PER_SECOND + 1);
    expect(sent[0]).toEqual([scopeId, callId, "/9j/camera"]);
    expect(backend.calling.picturesSent(callId)).toBe(sent.length);
  });

  it("turns off: the back end hears Off, the camera is let go of and no more pictures go", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId, true);
    await settle();
    const callId = backend.calling.play("video") ?? "";
    await settle(FAKE_ANSWER_MS + FAKE_CONNECT_MS + 500);
    expect(backend.calls("sendCallPicture").length).toBeGreaterThan(0);

    act(() => result.current.setOn(false));
    await settle();
    expect(cameraCalls(backend)).toEqual([true, false]);
    expect(backend.calling.isCameraOn(callId)).toBe(false);
    expect(opened.every((track) => track.stopped)).toBe(true);
    expect(result.current.video.local).toBeNull();
    const before = backend.calls("sendCallPicture").length;
    await settle(1_000);
    expect(backend.calls("sendCallPicture").length).toBe(before);

    // And on again: a new camera, and pictures again.
    act(() => result.current.setOn(true));
    await settle(500);
    expect(cameraCalls(backend)).toEqual([true, false, true]);
    expect(opened).toHaveLength(2);
    expect(backend.calls("sendCallPicture").length).toBeGreaterThan(before);
  });

  it("switches between the front camera and the back one on a phone, without turning off", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId, true);
    await settle();
    backend.calling.play("video");
    await settle();
    expect(result.current.video.canSwitch).toBe(true);

    act(() => result.current.video.switchCamera());
    await settle();
    expect(result.current.video.facing).toBe("environment");
    expect(opened.map(({ facing, stopped }) => [facing, stopped])).toEqual([
      ["user", true],
      ["environment", false],
    ]);
    expect(cameraCalls(backend)).toEqual([true]);
    act(() => result.current.video.switchCamera());
    await settle();
    expect(opened.map(({ facing }) => facing)).toEqual(["user", "environment", "user"]);
  });

  it("offers no switch where there is one camera", async () => {
    cameras = 1;
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId, true);
    await settle();
    backend.calling.play("video");
    await settle();
    expect(result.current.video.local).not.toBeNull();
    expect(result.current.video.canSwitch).toBe(false);
  });

  it("that is refused turns the switch off and says why", async () => {
    refusal = new DOMException("no", "NotAllowedError");
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId, true);
    await settle();
    backend.calling.play("video");
    await settle();
    expect(result.current.on).toBe(false);
    expect(result.current.video.error).toBe("denied");
    expect(callCameraMessage.denied).toBe("calls.camera-denied");
    expect(cameraCalls(backend)).toEqual([true, false]);

    // Tried again, it is asked for again.
    refusal = null;
    act(() => result.current.setOn(true));
    await settle();
    expect(result.current.video.error).toBeNull();
    expect(result.current.video.local).not.toBeNull();
  });

  it("that the system takes away turns the switch off", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId, true);
    await settle();
    backend.calling.play("video");
    await settle();
    act(() => opened[0]?.end());
    await settle();
    expect(result.current.on).toBe(false);
    expect(result.current.video.error).toBe("interrupted");
  });

  it("is let go of when the call ends", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId, true);
    await settle();
    const callId = backend.calling.play("video") ?? "";
    await settle(FAKE_ANSWER_MS + FAKE_CONNECT_MS);
    act(() => backend.calling.hangUp(callId));
    await settle();
    expect(result.current.call.machine.phase).toBe("ended");
    expect(opened.every((track) => track.stopped)).toBe(true);
    expect(result.current.video.local).toBeNull();
  });
});

describe("the other side's camera", () => {
  it("shows its pictures while the call is connected, and goes when no more come", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId, false);
    await settle();
    const callId = backend.calling.play("video") ?? "";
    await settle(FAKE_ANSWER_MS);
    // Taken, but not connected yet: nothing flows.
    expect(result.current.call.machine.phase).toBe("connecting");
    expect(result.current.video.remote).toBeNull();

    await settle(FAKE_CONNECT_MS + 200);
    expect(result.current.call.machine.phase).toBe("connected");
    expect(result.current.video.remote).toMatchObject({ width: 480, height: 640, url: expect.stringMatching(/^data:image\/jpeg;base64,\/9j\//) });
    // This device's camera stayed off.
    expect(getUserMedia).not.toHaveBeenCalled();

    act(() => backend.calling.peerCamera(callId, false));
    await settle(PICTURE_STALE_MS - 300);
    expect(result.current.video.remote).not.toBeNull();
    await settle(400);
    expect(result.current.video.remote).toBeNull();

    act(() => backend.calling.peerCamera(callId, true));
    await settle(200);
    expect(result.current.video.remote).not.toBeNull();
  });

  it("is gone when the call ends", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId, false);
    await settle();
    const callId = backend.calling.play("video") ?? "";
    await settle(FAKE_ANSWER_MS + FAKE_CONNECT_MS);
    await settle(200);
    expect(result.current.video.remote).not.toBeNull();
    act(() => backend.calling.hangUp(callId));
    await settle();
    expect(result.current.video.remote).toBeNull();
  });
});

describe("the camera's pictures", () => {
  it("are at most 640 pixels on their longest side, with even sides", () => {
    expect(pictureSize(1280, 720)).toEqual({ width: 640, height: 360 });
    expect(pictureSize(720, 1280)).toEqual({ width: 360, height: 640 });
    expect(pictureSize(480, 640)).toEqual({ width: 480, height: 640 });
    expect(pictureSize(321, 241)).toEqual({ width: 322, height: 242 });
  });

  it("know when there is a second camera", async () => {
    expect(await hasTwoCameras({ enumerateDevices: async () => [{ kind: "videoinput" }, { kind: "videoinput" }] as MediaDeviceInfo[] })).toBe(true);
    expect(await hasTwoCameras({ enumerateDevices: async () => [{ kind: "videoinput" }, { kind: "audioinput" }] as MediaDeviceInfo[] })).toBe(false);
    expect(await hasTwoCameras({} as MediaDevices)).toBe(false);
  });
});
