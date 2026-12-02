// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-ios/Group/GroupSharedMediaSection.swift (GroupSharedMediaThumbnail.maxThumbnailPixelSize):
// a tile keeps its picture at its own size.
import { afterEach, describe, expect, it, vi } from "vitest";
import { AttachmentReadError } from "../../backend/attachments";
import { coverSize, shrinkPicture, thumbnailPixelSize } from "./thumbnail";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a tile's picture", () => {
  it("needs 120 points at the screen's scale", () => {
    expect(thumbnailPixelSize(1)).toBe(120);
    expect(thumbnailPixelSize(2)).toBe(240);
    expect(thumbnailPixelSize(2.5)).toBe(300);
    expect(thumbnailPixelSize(0)).toBe(120);
  });

  it("covers the square with its shorter side, and is never made larger", () => {
    expect(coverSize(4000, 3000, 240)).toEqual({ width: 320, height: 240 });
    expect(coverSize(1000, 4000, 240)).toEqual({ width: 240, height: 960 });
    expect(coverSize(100, 80, 240)).toEqual({ width: 100, height: 80 });
  });

  it("is decoded once, drawn at the tile's size and let go", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(10))));
    const close = vi.fn();
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 4000, height: 3000, close })));
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, done) {
      done(new Blob([`${this.width}x${this.height}`]));
    });
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:small");

    expect(await shrinkPicture("attachment://picture", 240, 1000)).toBe("blob:small");
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 320, 240);
    expect(close).toHaveBeenCalled();
  });

  it("refuses a picture over the limit before decoding it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(2000))));
    const decode = vi.fn();
    vi.stubGlobal("createImageBitmap", decode);
    await expect(shrinkPicture("attachment://picture", 240, 1000)).rejects.toBeInstanceOf(AttachmentReadError);
    expect(decode).not.toHaveBeenCalled();
  });
});
