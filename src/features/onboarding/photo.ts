// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Components/PhotoSelectionFailure.swift,
// whitenoise-ios/whitenoise-ios/Core/AvatarImageCropEditor.swift (AvatarImageCropSource, normalizedImage, croppedJPEG)
// and whitenoise-mac/whitenoise-mac/Core/AvatarCrop/AvatarImageCropper.swift (croppedJPEG on white); the menu's rows from
// whitenoise-ios/whitenoise-ios/Components/WNPhotoMenu.swift (WNPhotoMenuAction.available)
import {
  byteCountIsAllowed,
  type Crop,
  cropRect,
  dimensionsAreAllowed,
  maximumEditorPixels,
  maximumEncodedBytes,
  outputPixels,
  outputQuality,
} from "./cropper";
import { PhotoStorageError } from "./createIdentity";
import type { ProfilePhoto } from "./service";

/** The failures of White Noise that a file can have; the others are of a download. */
export type PhotoFailure = "tooLarge" | "unsupported" | "preparation" | "storage";

export const canRetry = (failure: PhotoFailure) => failure === "preparation" || failure === "storage";

export class PhotoError extends Error {
  constructor(readonly failure: PhotoFailure) {
    super(failure);
  }
}

export function photoFailure(error: unknown): PhotoFailure {
  if (error instanceof PhotoError) return error.failure;
  return error instanceof PhotoStorageError ? "storage" : "preparation";
}

/** A picture upright and small enough to edit. */
export interface CropSource {
  url: string;
  width: number;
  height: number;
  image: CanvasImageSource;
  release(): void;
}

export interface PhotoTools {
  open(file: File): Promise<CropSource>;
  crop(source: CropSource, crop: Crop): Promise<ProfilePhoto>;
}

export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new PhotoError("unsupported"));
    image.src = url;
  });
}

function drawingOn(canvas: HTMLCanvasElement, width: number, height: number): CanvasRenderingContext2D {
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new PhotoError("preparation");
  context.imageSmoothingQuality = "high";
  return context;
}

function encoded(canvas: HTMLCanvasElement, type: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new PhotoError("preparation"))), type, outputQuality);
  });
}

async function base64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

/** A picture the app draws itself, as a photo. */
export async function drawnPhoto(side: number, draw: (context: CanvasRenderingContext2D) => void): Promise<ProfilePhoto> {
  const canvas = document.createElement("canvas");
  draw(drawingOn(canvas, side, side));
  const blob = await encoded(canvas, "image/jpeg");
  return { data: await base64(blob), mediaType: blob.type, dim: `${side}x${side}` };
}

/** Drawing it again leaves the place and the camera behind that the file tells of. */
export const browserPhotos: PhotoTools = {
  async open(file) {
    if (file.size > maximumEncodedBytes) throw new PhotoError("tooLarge");
    // White Noise reads no drawings, only pictures.
    if (!byteCountIsAllowed(file.size) || file.type === "image/svg+xml") throw new PhotoError("unsupported");
    const bytes = new Blob([await file.arrayBuffer()], { type: file.type });
    const url = URL.createObjectURL(bytes);
    try {
      const image = await loadImage(url);
      const size = { width: image.naturalWidth, height: image.naturalHeight };
      if (!dimensionsAreAllowed(size)) throw new PhotoError("unsupported");
      const scale = Math.min(1, maximumEditorPixels / Math.max(size.width, size.height));
      const width = Math.max(1, Math.round(size.width * scale));
      const height = Math.max(1, Math.round(size.height * scale));
      const canvas = document.createElement("canvas");
      drawingOn(canvas, width, height).drawImage(image, 0, 0, width, height);
      const shown = URL.createObjectURL(await encoded(canvas, "image/png"));
      return { url: shown, width, height, image: canvas, release: () => URL.revokeObjectURL(shown) };
    } finally {
      URL.revokeObjectURL(url);
    }
  },

  async crop(source, crop) {
    const { x, y, side } = cropRect(source, crop);
    const canvas = document.createElement("canvas");
    const context = drawingOn(canvas, outputPixels, outputPixels);
    // JPEG has no transparency.
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, outputPixels, outputPixels);
    context.drawImage(source.image, x, y, side, side, 0, 0, outputPixels, outputPixels);
    const blob = await encoded(canvas, "image/jpeg");
    // A web view that cannot write JPEG writes PNG.
    if (blob.type !== "image/jpeg") throw new PhotoError("preparation");
    return { data: await base64(blob), mediaType: blob.type, dim: `${outputPixels}x${outputPixels}` };
  },
};

export const photoUrl = (photo: ProfilePhoto) => `data:${photo.mediaType};base64,${photo.data}`;

/**
 * Where a new photo comes from: the web view's file field (the files, and on a phone its photos too), the camera, or the
 * Mac's Photos picker (#1095).
 */
export type PhotoSource = "library" | "camera" | "photos";

export type PhotoMenuAction = "camera" | "photos" | "choose" | "remove";

/**
 * The rows of the photo menu, as `WNPhotoMenuAction.available`: the camera where there is one, Choose from Photos before
 * Choose from Files where the app has a Photos picker of its own (the Mac's), Remove only for a photo.
 */
export function photoMenu({
  camera,
  photos = false,
  hasPhoto,
}: {
  camera: boolean;
  photos?: boolean;
  hasPhoto: boolean;
}): PhotoMenuAction[] {
  return [
    ...(camera ? (["camera"] as const) : []),
    ...(photos ? (["photos"] as const) : []),
    "choose",
    ...(hasPhoto ? (["remove"] as const) : []),
  ];
}

/** A picture the Mac's Photos picker gave in base64, as a file from the open panel is, for the same checks. */
export function pickedPhotoFile({ fileName, mediaType, data }: { fileName: string; mediaType: string; data: string }): File {
  const text = atob(data);
  const bytes = new Uint8Array(text.length);
  for (let at = 0; at < text.length; at += 1) bytes[at] = text.charCodeAt(at);
  return new File([bytes], fileName, { type: mediaType });
}

/** A phone or tablet: its web view's file field can open the camera. A computer's opens a panel of files only. */
export const hasCamera = () => window.matchMedia?.("(hover: none) and (pointer: coarse)").matches ?? false;
