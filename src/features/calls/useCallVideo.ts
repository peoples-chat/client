// SPDX-License-Identifier: AGPL-3.0-only
// The video of a call (#998): the camera, as the web view gives it, goes picture by picture to the back end's media
// engine (`setCallCamera`, `sendCallPicture`), and the other side's pictures come back (`openCallPictures`). The engine
// is Google's libwebrtc in the back end (core/crates/calls/src/webrtc.rs, docs/calls.md "Video"); White Noise has no calls.
import { useEffect, useState } from "react";
import { useBackend } from "../../backend/context";
import type { CallPicture } from "../../backend/backend";
import { followSubscription } from "../../backend/subscription";
import { useLatest } from "../../ui";
import {
  CameraError,
  type CameraFailure,
  type Facing,
  PICTURES_PER_SECOND,
  closeCallCamera,
  hasTwoCameras,
  openCallCamera,
  pictureUrl,
  takePicture,
} from "./camera";
import type { CallMachine } from "./machine";

/** How long after the other side's last picture its camera counts as off: no picture arrives while it is. */
export const PICTURE_STALE_MS = 1_500;

export interface RemotePicture {
  url: string;
  width: number;
  height: number;
}

export interface CallVideo {
  /** This device's camera, for the preview; `null` while it is off or starting. */
  local: MediaStream | null;
  facing: Facing;
  /** Whether there is another camera to switch to (phones). */
  canSwitch: boolean;
  /** Switches between the front camera and the one at the back. */
  switchCamera(): void;
  /** The other side's latest picture, while its camera is on; in a group call, the latest of anyone's. */
  remote: RemotePicture | null;
  /** The latest picture of each of the others whose camera is on, by lowercase account id (a group call's tiles). */
  remotes: ReadonlyMap<string, RemotePicture>;
  /** Why the camera did not start; cleared when it is turned on again. */
  error: CameraFailure | null;
}

const liveCallOf = (machine: CallMachine) =>
  machine.phase === "ringingOut" || machine.phase === "connecting" || machine.phase === "connected" ? machine.call.callId : null;

/**
 * The video of the call `machine` shows, in the scope `scopeId`. `cameraOn` is the user's switch; `onCameraFailed` turns
 * it off again when the camera cannot start or is taken away.
 */
export function useCallVideo(scopeId: string, machine: CallMachine, cameraOn: boolean, onCameraFailed: () => void): CallVideo {
  const backend = useBackend();
  const callId = liveCallOf(machine);
  const connected = machine.phase === "connected";
  const media = machine.phase === "connecting" || connected;
  const wanted = callId !== null && cameraOn;
  const [facing, setFacing] = useState<Facing>("user");
  const [local, setLocal] = useState<MediaStream | null>(null);
  const [canSwitch, setCanSwitch] = useState(false);
  const [error, setError] = useState<CameraFailure | null>(null);
  const [remotes, setRemotes] = useState<ReadonlyMap<string, RemotePicture>>(noPictures);
  const [latestFrom, setLatestFrom] = useState<string | null>(null);
  const failed = useLatest(onCameraFailed);

  // The back end sends pictures while the camera is on, and nothing (black) while it is off.
  useEffect(() => {
    if (callId === null) return;
    void backend.commands.setCallCamera(scopeId, callId, wanted).catch(() => {});
  }, [backend, scopeId, callId, wanted]);

  // The camera itself, while the switch is on: each switch of facing opens the other camera.
  useEffect(() => {
    if (!wanted) {
      setLocal(null);
      return;
    }
    let stopped = false;
    let opened: MediaStream | null = null;
    setError(null);
    const lost = () => {
      if (stopped) return;
      setError("interrupted");
      failed.current();
    };
    void openCallCamera(facing, { access: () => backend.commands.cameraAccess() })
      .then(async (stream) => {
        if (stopped) return closeCallCamera(stream);
        opened = stream;
        for (const track of stream.getVideoTracks()) track.addEventListener("ended", lost);
        setLocal(stream);
        const two = await hasTwoCameras();
        if (!stopped) setCanSwitch(two);
      })
      .catch((reason: unknown) => {
        if (stopped) return;
        setError(reason instanceof CameraError ? reason.failure : "configurationFailed");
        failed.current();
      });
    return () => {
      stopped = true;
      if (opened) {
        for (const track of opened.getVideoTracks()) track.removeEventListener("ended", lost);
        closeCallCamera(opened);
      }
      setLocal(null);
    };
    // `onCameraFailed` is the screen's, new on each render: the latest is called (`failed`), and the camera follows the
    // switch and the facing only.
  }, [backend, wanted, facing, failed]);

  // Its pictures go to the back end while the call is connected, one after the other, at most 15 a second.
  useEffect(() => {
    if (!local || !connected || callId === null) return;
    let stopped = false;
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = local;
    void video.play().catch(() => {});
    const canvas = document.createElement("canvas");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = async () => {
      if (stopped) return;
      const started = Date.now();
      const picture = takePicture(video, canvas);
      if (picture !== null) await backend.commands.sendCallPicture(scopeId, callId, picture).catch(() => {});
      if (stopped) return;
      timer = setTimeout(() => void next(), Math.max(0, 1000 / PICTURES_PER_SECOND - (Date.now() - started)));
    };
    void next();
    return () => {
      stopped = true;
      clearTimeout(timer);
      video.srcObject = null;
    };
  }, [backend, scopeId, callId, local, connected]);

  // The others' pictures, while the call has connections; none from someone for a while means their camera is off.
  useEffect(() => {
    setRemotes(noPictures);
    setLatestFrom(null);
    if (!media || callId === null) return;
    const stale = new Map<string, ReturnType<typeof setTimeout>>();
    const shown = (picture: CallPicture | null) => {
      if (!picture || picture.callId !== callId) return;
      const from = picture.accountIdHex.toLowerCase();
      const next = { url: pictureUrl(picture.jpegBase64), width: picture.width, height: picture.height };
      setRemotes((now) => new Map(now).set(from, next));
      setLatestFrom(from);
      clearTimeout(stale.get(from));
      stale.set(
        from,
        setTimeout(() => {
          stale.delete(from);
          setRemotes((now) => {
            const left = new Map(now);
            left.delete(from);
            return left;
          });
        }, PICTURE_STALE_MS),
      );
    };
    const stop = followSubscription<CallPicture | null>(backend, (channel) => backend.commands.openCallPictures(scopeId, callId, channel), {
      onSnapshot: shown,
      onUpdate: shown,
    });
    return () => {
      for (const timer of stale.values()) clearTimeout(timer);
      stop();
    };
  }, [backend, scopeId, callId, media]);

  const remote = (latestFrom !== null ? remotes.get(latestFrom) : undefined) ?? remotes.values().next().value ?? null;
  return {
    local: wanted ? local : null,
    facing,
    canSwitch: wanted && canSwitch,
    switchCamera: () => setFacing((now) => (now === "user" ? "environment" : "user")),
    remote,
    remotes,
    error,
  };
}

const noPictures: ReadonlyMap<string, RemotePicture> = new Map();
