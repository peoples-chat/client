// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AvatarImageCropEditor.swift (AvatarImageCropper) and
// whitenoise-mac/whitenoise-mac/Core/AvatarCrop/AvatarImageCropper.swift (rezoomedOffset, cropRect)
// Where a picture lies under the crop circle: scaled to cover a square, then zoomed, then moved from the middle.

export interface Size {
  width: number;
  height: number;
}

/** From the middle, in the crop square's pixels. */
export interface Offset {
  x: number;
  y: number;
}

export interface Crop {
  side: number;
  zoom: number;
  offset: Offset;
}

export const maximumZoom = 6;
export const maximumEncodedBytes = 25 * 1024 * 1024;
export const maximumSourcePixels = 80_000_000;
export const maximumEditorPixels = 2048;
export const outputPixels = 1024;
export const outputQuality = 0.92;
export const maximumCropSide = 300;
export const minimumCropSide = 140;

export const byteCountIsAllowed = (count: number) => count > 0 && count <= maximumEncodedBytes;
export const dimensionsAreAllowed = ({ width, height }: Size) =>
  width > 0 && height > 0 && width * height <= maximumSourcePixels;

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

const coverScale = (image: Size, side: number) => Math.max(side / image.width, side / image.height);

export function displayedSize(image: Size, { side, zoom }: Pick<Crop, "side" | "zoom">): Size {
  const scale = coverScale(image, side) * zoom;
  return { width: image.width * scale, height: image.height * scale };
}

/** Pulled back until the picture covers the whole square. */
export function clampedOffset(offset: Offset, image: Size, crop: Pick<Crop, "side" | "zoom">): Offset {
  const shown = displayedSize(image, crop);
  const x = Math.max(0, (shown.width - crop.side) / 2);
  const y = Math.max(0, (shown.height - crop.side) / 2);
  // Never -0.
  return { x: clamp(offset.x, -x, x) + 0, y: clamp(offset.y, -y, y) + 0 };
}

export function fittedCropSide({ width, height }: Size): number {
  const side = Math.min(width, height);
  return side > 0 ? clamp(side, minimumCropSide, maximumCropSide) : minimumCropSide;
}

export const initialCrop = (side: number): Crop => ({ side, zoom: 1, offset: { x: 0, y: 0 } });

export function moved(crop: Crop, image: Size, by: Offset): Crop {
  const offset = { x: crop.offset.x + by.x, y: crop.offset.y + by.y };
  return { ...crop, offset: clampedOffset(offset, image, crop) };
}

/** The point in the middle stays there. */
export function zoomed(crop: Crop, image: Size, zoom: number): Crop {
  const next = Number.isFinite(zoom) ? clamp(zoom, 1, maximumZoom) : 1;
  const ratio = next / crop.zoom;
  const offset = { x: crop.offset.x * ratio, y: crop.offset.y * ratio };
  return { ...crop, zoom: next, offset: clampedOffset(offset, image, { side: crop.side, zoom: next }) };
}

/** The same framing in a square of another size. */
export function resized(crop: Crop, image: Size, side: number): Crop {
  const ratio = side / crop.side;
  const offset = { x: crop.offset.x * ratio, y: crop.offset.y * ratio };
  return { side, zoom: crop.zoom, offset: clampedOffset(offset, image, { side, zoom: crop.zoom }) };
}

/** The square of the picture's own pixels that is inside. */
export function cropRect(image: Size, { side, zoom, offset }: Crop): { x: number; y: number; side: number } {
  const scale = coverScale(image, side) * zoom;
  const length = Math.min(Math.max(1, Math.round(side / scale)), Math.floor(image.width), Math.floor(image.height));
  const start = (size: number, shift: number) =>
    clamp(Math.round(size / 2 - shift / scale - length / 2), 0, size - length);
  return { x: start(image.width, offset.x), y: start(image.height, offset.y), side: length };
}
