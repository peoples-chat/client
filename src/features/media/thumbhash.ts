// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/ThumbHash.swift (decodedImage)
// A blurred picture in a few bytes, shown until the real one is there. From ThumbHash by Evan Wallace, under the MIT licence:
//
//   Copyright (c) 2023 Evan Wallace
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation
//   files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy,
//   modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
//   Software is furnished to do so, subject to the following conditions: The above copyright notice and this permission notice
//   shall be included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY
//   OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR
//   PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
//   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR
//   THE USE OR OTHER DEALINGS IN THE SOFTWARE.

const maxEncoded = 64;
const edge = 32;

export interface ThumbImage {
  width: number;
  height: number;
  rgba: Uint8ClampedArray<ArrayBuffer>;
}

function bytesOf(encoded: string): number[] | null {
  if (encoded === "" || encoded.length > maxEncoded || !/^[0-9A-Za-z+/]+={0,2}$/.test(encoded)) return null;
  try {
    const bytes = [...atob(encoded)].map((letter) => letter.charCodeAt(0));
    return bytes.length >= 5 ? bytes : null;
  } catch {
    return null;
  }
}

/** Null for what is none. Others say it, so its size is bounded. */
export function decodeThumbhash(encoded: string): ThumbImage | null {
  const hash = bytesOf(encoded);
  if (!hash) return null;
  const at = (index: number) => hash[index] ?? 0;
  const header24 = at(0) | (at(1) << 8) | (at(2) << 16);
  const header16 = at(3) | (at(4) << 8);
  const lightDc = (header24 & 63) / 63;
  const pDc = ((header24 >> 6) & 63) / 31.5 - 1;
  const qDc = ((header24 >> 12) & 63) / 31.5 - 1;
  const lightScale = ((header24 >> 18) & 31) / 31;
  const hasAlpha = header24 >> 23 === 1;
  const pScale = ((header16 >> 3) & 63) / 63;
  const qScale = ((header16 >> 9) & 63) / 63;
  const isLandscape = header16 >> 15 === 1;
  const detail = hasAlpha ? 5 : 7;
  const lightX = Math.max(3, isLandscape ? detail : header16 & 7);
  const lightY = Math.max(3, isLandscape ? header16 & 7 : detail);
  if (hasAlpha && hash.length < 6) return null;
  const alphaDc = hasAlpha ? (at(5) & 15) / 15 : 1;
  const alphaScale = (at(5) >> 4) / 15;

  let next = 0;
  const start = hasAlpha ? 6 : 5;
  const channel = (nx: number, ny: number, scale: number) => {
    const values: number[] = [];
    for (let cy = 0; cy < ny; cy += 1) {
      for (let cx = cy > 0 ? 0 : 1; cx * ny < nx * (ny - cy); cx += 1) {
        // A hash that ends early is neutral from there.
        const half = ((hash[start + (next >> 1)] ?? 0x77) >> ((next & 1) << 2)) & 15;
        values.push((half / 7.5 - 1) * scale);
        next += 1;
      }
    }
    return values;
  };
  const lightAc = channel(lightX, lightY, lightScale);
  const pAc = channel(3, 3, pScale * 1.25);
  const qAc = channel(3, 3, qScale * 1.25);
  const alphaAc = hasAlpha ? channel(5, 5, alphaScale) : [];

  const ratio = lightX / lightY;
  const width = ratio > 1 ? edge : Math.max(1, Math.round(edge * ratio));
  const height = ratio > 1 ? Math.max(1, Math.round(edge / ratio)) : edge;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const basis = (position: number, length: number) =>
    Array.from({ length: Math.max(lightX, lightY, 5) }, (_, c) => Math.cos((Math.PI / length) * (position + 0.5) * c));
  const columns = Array.from({ length: width }, (_, x) => basis(x, width));

  for (let y = 0; y < height; y += 1) {
    const fy = basis(y, height);
    for (let x = 0; x < width; x += 1) {
      const fx = columns[x] ?? [];
      const sum = (ac: number[], nx: number, ny: number, dc: number) => {
        let [total, index] = [dc, 0];
        for (let cy = 0; cy < ny; cy += 1) {
          for (let cx = cy > 0 ? 0 : 1; cx * ny < nx * (ny - cy); cx += 1) {
            total += (ac[index] ?? 0) * (fx[cx] ?? 0) * (fy[cy] ?? 0) * 2;
            index += 1;
          }
        }
        return total;
      };
      const light = sum(lightAc, lightX, lightY, lightDc);
      const p = sum(pAc, 3, 3, pDc);
      const q = sum(qAc, 3, 3, qDc);
      const alpha = hasAlpha ? sum(alphaAc, 5, 5, alphaDc) : 1;
      const blue = light - (2 / 3) * p;
      const red = (3 * light - blue + q) / 2;
      const pixel = [red, red - q, blue, alpha].map((value) => Math.trunc(255 * Math.min(1, Math.max(0, value))));
      rgba.set(pixel, (y * width + x) * 4);
    }
  }
  return { width, height, rgba };
}
