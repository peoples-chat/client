// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. A picture that can be painted on a thing.

export async function decodeImage(src: string): Promise<HTMLImageElement> {
  const image = new Image();
  // Else a picture from one of the app's own schemes could be shown, but not painted on a thing.
  if (!/^(data|blob):/.test(src)) image.crossOrigin = "anonymous";
  image.src = src;
  await image.decode();
  return image;
}
