// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise, in whitenoise-ios/whitenoise-ios/Conversation/: GIFPlaybackAdmission.swift, AttachmentGIF.swift
// (source: the limits of an attached GIF) and GiphyRemoteMedia.swift (GiphyPlaybackBudget)
// Which GIFs may play. A GIF's size in bytes says nothing of the work its frames make, so its blocks are read first.

const maxEdge = 4096;
const maxFrames = 1000;
const maxCanvasPixels = 4 * 1024 * 1024;
const maxPixelsAcrossFrames = 32 * 1024 * 1024;

/** Of a GIF at GIPHY. */
export const remoteGifBytes = 5 * 1024 * 1024;
/** Of one that is attached. */
export const attachedGifBytes = 10 * 1024 * 1024;

export interface GifShape {
  width: number;
  height: number;
  frames: number;
  /** What the frames draw, which can be less than the canvas each. */
  framePixels: number;
}

/**
 * Walks the blocks and draws nothing. Null for what is no whole GIF. `strict` takes only blocks that draw as expected, and
 * nothing after the end.
 */
export function readGif(bytes: Uint8Array, strict: boolean): GifShape | null {
  let at = 0;
  const byte = () => (at < bytes.length ? (bytes[at++] ?? -1) : -1);
  const word = () => {
    const low = byte();
    const high = byte();
    return low < 0 || high < 0 ? -1 : low | (high << 8);
  };
  const skip = (count: number) => {
    if (count > bytes.length - at) return false;
    at += count;
    return true;
  };
  const colours = (flags: number) => (flags & 0x80) === 0 || skip(3 * 2 ** ((flags & 7) + 1));
  const blocks = () => {
    for (let length = byte(); length >= 0; length = byte()) {
      if (length === 0) return true;
      if (!skip(length)) return false;
    }
    return false;
  };

  const signature = String.fromCharCode(...bytes.subarray(0, 6));
  if (signature !== "GIF87a" && signature !== "GIF89a") return null;
  at = 6;
  const [width, height, flags] = [word(), word(), byte()];
  const edge = (value: number) => value >= 1 && value <= maxEdge;
  if (!edge(width) || !edge(height) || flags < 0 || !skip(2) || !colours(flags)) return null;

  let frames = 0;
  let framePixels = 0;
  for (;;) {
    switch (byte()) {
      case 0x3b:
        if (strict && at !== bytes.length) return null;
        return { width, height, frames, framePixels };
      case 0x21: {
        const label = byte();
        if (label < 0) return null;
        if (strict) {
          if (label === 0xf9) {
            if (byte() !== 4 || !skip(4) || byte() !== 0) return null;
            break;
          }
          if (label === 0xff) {
            if (byte() !== 11 || !skip(11) || !blocks()) return null;
            break;
          }
          if (label !== 0xfe) return null;
        }
        if (!blocks()) return null;
        break;
      }
      case 0x2c: {
        const [left, top, frameWidth, frameHeight, frameFlags] = [word(), word(), word(), word(), byte()];
        if (left < 0 || top < 0 || frameFlags < 0 || !edge(frameWidth) || !edge(frameHeight)) return null;
        if (strict && (left + frameWidth > width || top + frameHeight > height || (frameFlags & 0x18) !== 0)) return null;
        if (!colours(frameFlags)) return null;
        const codeSize = byte();
        if (codeSize < 2 || codeSize > 8) return null;
        frames += 1;
        framePixels += frameWidth * frameHeight;
        if (frames > maxFrames || framePixels > maxPixelsAcrossFrames || !blocks()) return null;
        break;
      }
      default:
        return null;
    }
  }
}

const bounded = ({ width, height, frames }: GifShape) =>
  frames >= 1 && width * height <= Math.floor(maxPixelsAcrossFrames / frames);

/** An attached GIF. One frame is a picture. */
export function attachedGifPlays(bytes: Uint8Array): boolean {
  if (bytes.length > attachedGifBytes) return false;
  const gif = readGif(bytes, false);
  return gif !== null && bounded(gif) && gif.frames > 1;
}

/** A GIF at GIPHY. Null when it may not be shown at all. */
export function admitRemoteGif(bytes: Uint8Array): GifShape | null {
  if (bytes.length < 14 || bytes.length > remoteGifBytes) return null;
  const gif = readGif(bytes, true);
  return gif && gif.frames > 1 && gif.width * gif.height <= maxCanvasPixels && bounded(gif) ? gif : null;
}

/** Only so many GIFs play at once; the others wait their turn. */
export function createPlaybackBudget(most: number) {
  let playing = 0;
  const waiting: (() => void)[] = [];
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else playing -= 1;
  };
  return {
    /** Calls `play` when there is room, at once or later. What it answers gives the room back. */
    acquire(play: () => void): () => void {
      let state: "waiting" | "playing" | "over" = "waiting";
      const start = () => {
        state = "playing";
        play();
      };
      if (playing < most) {
        playing += 1;
        start();
      } else {
        waiting.push(start);
      }
      return () => {
        if (state === "waiting") waiting.splice(waiting.indexOf(start), 1);
        else if (state === "playing") release();
        state = "over";
      };
    },
  };
}

export const playbackBudget = createPlaybackBudget(6);
