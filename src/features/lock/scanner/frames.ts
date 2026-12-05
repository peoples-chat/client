// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Profile/QRScannerFrameDetector.swift
// The QR codes in a picture. Web views on iOS have no detector of their own, so jsQR reads it.
import type JsQr from "jsqr";
import { frameInterval } from "./reader";

/** Longer sides are made smaller: a code in front of the camera stays large enough to be read. */
const longestSide = 800;

export function frameSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, longestSide / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

/** One at most: jsQR finds one code in a picture. */
export function codesIn(read: typeof JsQr, { data, width, height }: Pick<ImageData, "data" | "width" | "height">): string[] {
  const text = read(data, width, height)?.data;
  return text ? [text] : [];
}

/** Reads the video's frames until the returned function is called. */
export function readFrames(video: HTMLVideoElement, onFrame: (payloads: string[]) => void): () => void {
  const canvas = document.createElement("canvas");
  let running = true;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function run() {
    const { default: read } = await import("jsqr");
    const step = () => {
      if (!running) return;
      try {
        if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0) {
          const { width, height } = frameSize(video.videoWidth, video.videoHeight);
          canvas.width = width;
          canvas.height = height;
          const context = canvas.getContext("2d", { willReadFrequently: true });
          context?.drawImage(video, 0, 0, width, height);
          const picture = context?.getImageData(0, 0, width, height);
          if (picture) onFrame(codesIn(read, picture));
        }
      } catch {
        // A frame that could not be read says nothing about what is in front of the camera.
      }
      timer = setTimeout(step, frameInterval);
    };
    step();
  }
  // Without the reader the camera shows, and nothing is found; the next opening loads it again.
  run().catch(() => {});

  return () => {
    running = false;
    clearTimeout(timer);
  };
}
