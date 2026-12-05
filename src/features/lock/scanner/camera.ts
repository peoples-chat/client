// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Profile/QRScannerFailure.swift, QRScannerView.swift
// (ScannerViewController) and QRScannerUnavailableView.swift (message)
// The camera, as the web view gives it, and why it does not.
import type { CameraAccess } from "../../../backend/backend";
import type { MessageKey } from "../../../i18n";

export type CameraFailure = "denied" | "restricted" | "noCamera" | "configurationFailed" | "cameraInUse" | "interrupted";

export type Recovery = "settings" | "retry" | "none";

export const recoveryOf: Record<CameraFailure, Recovery> = {
  denied: "settings",
  restricted: "none",
  noCamera: "none",
  configurationFailed: "retry",
  cameraInUse: "retry",
  interrupted: "retry",
};

export const failureMessage: Record<CameraFailure, MessageKey> = {
  denied: "lock.camera-denied",
  restricted: "lock.camera-restricted",
  noCamera: "lock.no-camera",
  configurationFailed: "lock.camera-failed",
  cameraInUse: "lock.camera-in-use",
  interrupted: "lock.camera-interrupted",
};

/** Its failure is why there is no camera. */
export class CameraError extends Error {
  readonly failure: CameraFailure;
  constructor(failure: CameraFailure) {
    super(failure);
    this.failure = failure;
  }
}

/** What is known before the camera is asked for. A refusal counts also where no camera is found. */
export function preflight(access: CameraAccess, hasCamera: boolean): CameraFailure | null {
  if (access === "denied" || access === "restricted") return access;
  return hasCamera ? null : "noCamera";
}

/** `access` is what the system says after the attempt: the web view says the same for a refusal and a restriction. */
export function openFailure(error: unknown, access: CameraAccess): CameraFailure {
  const name = error instanceof Error || error instanceof DOMException ? error.name : "";
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return access === "restricted" ? "restricted" : "denied";
    case "NotFoundError":
    case "OverconstrainedError":
      return "noCamera";
    case "NotReadableError":
    case "AbortError":
      return "cameraInUse";
    default:
      return "configurationFailed";
  }
}

export interface CameraOptions {
  access(): Promise<CameraAccess>;
  devices?: Pick<MediaDevices, "getUserMedia"> | undefined;
}

/** The camera at the back. Throws a `CameraError`. Asks the user, the first time. */
export async function openCamera({ access, devices = navigator.mediaDevices }: CameraOptions): Promise<MediaStream> {
  // What the system does not say shows when the camera is asked for.
  const ask = () => access().catch((): CameraAccess => "notDetermined");
  const known = preflight(await ask(), devices !== undefined);
  if (known || !devices) throw new CameraError(known ?? "noCamera");
  try {
    return await devices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
    });
  } catch (error) {
    throw new CameraError(openFailure(error, await ask()));
  }
}

export function closeCamera(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop();
}

/** Runs `onInterrupted` when the system takes the camera away. */
export function watchCamera(stream: MediaStream, onInterrupted: () => void): () => void {
  const tracks = stream.getVideoTracks();
  for (const track of tracks) {
    track.addEventListener("ended", onInterrupted);
    track.addEventListener("mute", onInterrupted);
  }
  return () => {
    for (const track of tracks) {
      track.removeEventListener("ended", onInterrupted);
      track.removeEventListener("mute", onInterrupted);
    }
  };
}
