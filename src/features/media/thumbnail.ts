// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/GroupSharedMediaSection.swift (GroupSharedMediaThumbnail:
// maxThumbnailPixelSize, and MessageMediaThumbnailDecoder.image(data:maxPixelSize:scale:) that it decodes with)
// A picture for a small tile, kept at the tile's size: the full picture is decoded once, drawn small, and let go.
import { useEffect, useState } from "react";
import { attachmentBytes } from "../../backend/attachments";

/** A shared-media tile's side in CSS pixels (GroupSharedMediaThumbnail.pointSize). */
export const thumbnailPointSize = 120;

/** The longest side the kept picture needs: the tile's side on this screen (`maxThumbnailPixelSize`). */
export const thumbnailPixelSize = (scale: number) => Math.max(1, Math.ceil(thumbnailPointSize * Math.max(1, scale)));

/** The size to draw a picture at so that it covers a square of `side` pixels: never larger than it is. */
export function coverSize(width: number, height: number, side: number): { width: number; height: number } {
  const factor = Math.min(1, side / Math.min(width, height));
  return { width: Math.max(1, Math.round(width * factor)), height: Math.max(1, Math.round(height * factor)) };
}

/** Whether this web view can draw a picture small. Where it cannot, the picture is shown as it is. */
const canShrink = () =>
  typeof createImageBitmap === "function" && typeof document !== "undefined" && typeof URL.createObjectURL === "function";

/** The picture at `url`, `byteLimit` bytes at most, drawn to cover `side` pixels. The caller revokes the address. */
export async function shrinkPicture(url: string, side: number, byteLimit: number, signal?: AbortSignal): Promise<string> {
  const bytes = await attachmentBytes(url, byteLimit, signal);
  const bitmap = await createImageBitmap(new Blob([bytes]));
  try {
    signal?.throwIfAborted();
    const size = coverSize(bitmap.width, bitmap.height, side);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no canvas");
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    const small = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
    if (!small) throw new Error("no picture");
    signal?.throwIfAborted();
    return URL.createObjectURL(small);
  } finally {
    bitmap.close();
  }
}

/**
 * What a tile shows for the picture at `url`: the small copy once it is made, the picture itself where it cannot be made
 * (a web view without the means, a kind it does not decode), and nothing before.
 */
export function useThumbnail(url: string | null, byteLimit: number): string | null {
  const [shown, setShown] = useState<{ from: string; url: string } | null>(null);
  useEffect(() => {
    if (url === null) return;
    if (!canShrink()) {
      setShown({ from: url, url });
      return;
    }
    const controller = new AbortController();
    let made: string | null = null;
    const side = thumbnailPixelSize(window.devicePixelRatio || 1);
    shrinkPicture(url, side, byteLimit, controller.signal).then(
      (small) => {
        made = small;
        if (controller.signal.aborted) URL.revokeObjectURL(small);
        else setShown({ from: url, url: small });
      },
      () => !controller.signal.aborted && setShown({ from: url, url }),
    );
    return () => {
      controller.abort();
      if (made !== null) URL.revokeObjectURL(made);
    };
  }, [url, byteLimit]);
  return url !== null && shown?.from === url ? shown.url : null;
}
