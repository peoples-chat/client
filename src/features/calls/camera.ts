// SPDX-License-Identifier: AGPL-3.0-only
// The camera of a video call (#998), as the web view gives it. Why it does not is the scanner's (translated from
// whitenoise-ios/whitenoise-ios/Profile/QRScannerFailure.swift, in ../lock/scanner/camera.ts), with the call's own
// sentence for a refusal. White Noise has no calls; the media engine that sends the pictures is the back end's
// (core/crates/calls/src/video.rs, docs/calls.md "Video").
import type { CameraAccess } from "../../backend/backend";
import type { MessageKey } from "../../i18n";
import { CameraError, type CameraFailure, failureMessage, openFailure, preflight } from "../lock/scanner/camera";

export { CameraError, type CameraFailure } from "../lock/scanner/camera";

/** The front camera, or the one at the back. */
export type Facing = "user" | "environment";

/** What the call screen says when the camera does not start. */
export const callCameraMessage: Record<CameraFailure, MessageKey> = { ...failureMessage, denied: "calls.camera-denied" };

/** The longest side of a picture that goes to the other side, and its JPEG quality. */
export const PICTURE_SIDE = 640;
export const PICTURE_QUALITY = 0.7;
/** How many pictures a second go to the other side, as the back end shows them (`PICTURES_PER_SECOND`). */
export const PICTURES_PER_SECOND = 15;

export interface CallCameraOptions {
  access(): Promise<CameraAccess>;
  devices?: Pick<MediaDevices, "getUserMedia"> | undefined;
}

/** The camera facing `facing`, without sound (the back end has the microphone). Throws a `CameraError`. */
export async function openCallCamera(facing: Facing, { access, devices = navigator.mediaDevices }: CallCameraOptions): Promise<MediaStream> {
  const ask = () => access().catch((): CameraAccess => "notDetermined");
  const known = preflight(await ask(), devices !== undefined);
  if (known || !devices) throw new CameraError(known ?? "noCamera");
  try {
    return await devices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: facing }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: PICTURES_PER_SECOND } },
    });
  } catch (error) {
    throw new CameraError(openFailure(error, await ask()));
  }
}

export function closeCallCamera(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop();
}

/** Whether there is a second camera to switch to: phones have one at the front and one at the back. */
export async function hasTwoCameras(devices: Pick<MediaDevices, "enumerateDevices"> | undefined = navigator.mediaDevices): Promise<boolean> {
  if (!devices?.enumerateDevices) return false;
  try {
    return (await devices.enumerateDevices()).filter(({ kind }) => kind === "videoinput").length >= 2;
  } catch {
    return false;
  }
}

/** The size a picture of `width × height` is sent at: its longest side at most `PICTURE_SIDE`, both sides even. */
export function pictureSize(width: number, height: number, side = PICTURE_SIDE): { width: number; height: number } {
  const scale = Math.min(1, side / Math.max(width, height, 1));
  const even = (value: number) => Math.max(2, 2 * Math.round((value * scale) / 2));
  return { width: even(width), height: even(height) };
}

const JPEG_PREFIX = "data:image/jpeg;base64,";

/** The camera's picture now, as a JPEG in base64; `null` before the camera shows one. */
export function takePicture(video: HTMLVideoElement, canvas: HTMLCanvasElement): string | null {
  if (video.readyState < 2 || video.videoWidth === 0) return null;
  const { width, height } = pictureSize(video.videoWidth, video.videoHeight);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.drawImage(video, 0, 0, width, height);
  const url = canvas.toDataURL("image/jpeg", PICTURE_QUALITY);
  return url.startsWith(JPEG_PREFIX) ? url.slice(JPEG_PREFIX.length) : null;
}

/** A picture from the back end as something an `<img>` shows. */
export const pictureUrl = (jpegBase64: string) => `${JPEG_PREFIX}${jpegBase64}`;
