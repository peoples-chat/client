// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. The pictures on the things: loaded once, their colours, and one's own made small enough to keep.
import { useEffect, useState } from "react";
import type { WallPiece } from "../../backend/wall";
import { decodeImage } from "./image";

export type Rgb = readonly [number, number, number];

const loaded = new Map<string, HTMLImageElement | null>();
const loading = new Map<string, Promise<void>>();
const most = 60;

/** The cover, once it is loaded; null while it is not, and when there is none or it cannot be shown. */
export const coverOf = ({ cover }: Pick<WallPiece, "cover">): HTMLImageElement | null => (cover === null ? null : (loaded.get(cover) ?? null));

export function aspectOf(piece: Pick<WallPiece, "cover">): number | null {
  const image = coverOf(piece);
  return image && image.naturalHeight > 0 ? image.naturalWidth / image.naturalHeight : null;
}

export function loadCover(cover: string | null): Promise<void> {
  if (cover === null || loaded.has(cover)) return Promise.resolve();
  const running = loading.get(cover);
  if (running) return running;
  const started = decodeImage(cover)
    .catch(() => null)
    .then((image) => {
      loading.delete(cover);
      for (const oldest of loaded.keys()) {
        if (loaded.size < most) break;
        loaded.delete(oldest);
      }
      loaded.set(cover, image);
    });
  loading.set(cover, started);
  return started;
}

/** Whether every cover is loaded, or known not to load. */
export function useCovers(pieces: readonly WallPiece[]): boolean {
  const key = pieces.map(({ cover }) => cover ?? "").join("\n");
  const [ready, setReady] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    void Promise.all(pieces.map(({ cover }) => loadCover(cover))).then(() => {
      if (current) setReady(key);
    });
    return () => {
      current = false;
    };
  }, [key]);
  return ready === key;
}

const context = (width: number, height: number) => {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext("2d", { willReadFrequently: true });
};

export const luminance = (rgb: Rgb) => {
  const [r, g, b] = rgb.map((value) => (value / 255 <= 0.03928 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4)) as unknown as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const main = new WeakMap<HTMLImageElement, Rgb>();
const edges = new WeakMap<HTMLImageElement, Rgb>();
const paper: Rgb = [244, 234, 214];

function remembered(kept: WeakMap<HTMLImageElement, Rgb>, image: HTMLImageElement, find: () => Rgb | null): Rgb {
  const known = kept.get(image);
  if (known) return known;
  let found: Rgb | null = null;
  try {
    found = find();
  } catch {
    // A picture that may be shown but not read back (WallPiece.cover).
  }
  kept.set(image, found ?? paper);
  return found ?? paper;
}

/** The colour there is most of, where a strong one counts for more than a dull one. */
export const mainColour = (image: HTMLImageElement): Rgb =>
  remembered(main, image, () => {
    const small = context(28, 28);
    if (!small) return null;
    small.drawImage(image, 0, 0, 28, 28);
    const { data } = small.getImageData(0, 0, 28, 28);
    const sums = new Map<number, [number, number, number, number]>();
    for (let i = 0; i < data.length; i += 4) {
      const [r = 0, g = 0, b = 0] = data.subarray(i, i + 3);
      const high = Math.max(r, g, b);
      const weight = 0.12 + (high === 0 ? 0 : (high - Math.min(r, g, b)) / 255);
      const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
      const sum = sums.get(key) ?? [0, 0, 0, 0];
      sums.set(key, [sum[0] + r * weight, sum[1] + g * weight, sum[2] + b * weight, sum[3] + weight]);
    }
    const [r = 0, g = 0, b = 0, weight = 1] = [...sums.values()].sort((a, z) => z[3] - a[3])[0] ?? [];
    return [r / weight, g / weight, b / weight];
  });

/** The colour along its left side, which a book's jacket goes on with round its back. */
export const edgeColour = (image: HTMLImageElement): Rgb =>
  remembered(edges, image, () => {
    const strip = context(1, 12);
    if (!strip) return null;
    strip.imageSmoothingQuality = "high";
    strip.drawImage(image, 0, 0, image.naturalWidth * 0.05, image.naturalHeight, 0, 0, 1, 12);
    const { data } = strip.getImageData(0, 0, 1, 12);
    const colours = Array.from({ length: 12 }, (_, i): Rgb => [data[i * 4] ?? 0, data[i * 4 + 1] ?? 0, data[i * 4 + 2] ?? 0]);
    return colours.sort((a, z) => luminance(a) - luminance(z))[6] ?? null;
  });

const largest = 760;

/** The part of a shop's picture that is not the white around the thing, as shares of it. */
function insideWhite(picture: ImageBitmap): [number, number, number, number] | null {
  const scale = Math.min(1, 300 / Math.max(picture.width, picture.height));
  const [width, height] = [Math.max(1, Math.round(picture.width * scale)), Math.max(1, Math.round(picture.height * scale))];
  const small = context(width, height);
  if (!small) return null;
  small.fillStyle = "#fff";
  small.fillRect(0, 0, width, height);
  small.drawImage(picture, 0, 0, width, height);
  const { data } = small.getImageData(0, 0, width, height);
  let [left, right, top, bottom] = [width, 0, height, 0];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      if (Math.min(data[at] ?? 0, data[at + 1] ?? 0, data[at + 2] ?? 0) >= 244) continue;
      [left, right, top, bottom] = [Math.min(left, x), Math.max(right, x), Math.min(top, y), Math.max(bottom, y)];
    }
  }
  if (right - left < width * 0.3 || bottom - top < height * 0.3) return null;
  return [left / width, top / height, (right - left + 1) / width, (bottom - top + 1) / height];
}

/** A picture as a piece keeps it: a JPEG of at most 760 px. `trim` takes the white off that a shop puts around a box. */
export async function smallCover(file: Blob, trim = false): Promise<string> {
  const picture = await createImageBitmap(file);
  const [x, y, w, h] = (trim ? insideWhite(picture) : null) ?? [0, 0, 1, 1];
  const [width, height] = [picture.width * w, picture.height * h];
  const scale = Math.min(1, largest / Math.max(width, height));
  const canvas = context(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  if (!canvas) throw new Error("no canvas");
  canvas.fillStyle = "#f4ead6";
  canvas.fillRect(0, 0, canvas.canvas.width, canvas.canvas.height);
  canvas.imageSmoothingQuality = "high";
  canvas.drawImage(picture, picture.width * x, picture.height * y, width, height, 0, 0, canvas.canvas.width, canvas.canvas.height);
  picture.close();
  return canvas.canvas.toDataURL("image/jpeg", 0.82);
}
