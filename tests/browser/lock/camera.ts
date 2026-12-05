// SPDX-License-Identifier: AGPL-3.0-only
// What the browser's camera sees: a film of one picture with a QR code in it.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { qrModules, quietZone } from "../../../src/features/profile/qrCode";

const width = 640;
const height = 480;

/** Writes the film (Y4M: the brightness of each pixel, then two small pictures of its colour) and answers where it is. */
export function film(name: string, text: string): string {
  const grid = qrModules(text);
  if (!grid) throw new Error("There is no code for that text");
  const modules = grid.length + 2 * quietZone;
  const scale = Math.floor((height - 60) / modules);
  const [left, top] = [(width - modules * scale) / 2, (height - modules * scale) / 2];
  const luma = Buffer.alloc(width * height, 150);
  for (let y = 0; y < modules * scale; y += 1) {
    for (let x = 0; x < modules * scale; x += 1) {
      const dark = grid[Math.floor(y / scale) - quietZone]?.[Math.floor(x / scale) - quietZone];
      luma[(Math.floor(top) + y) * width + Math.floor(left) + x] = dark ? 20 : 235;
    }
  }
  const chroma = Buffer.alloc((width * height) / 2, 128);
  const frame = Buffer.concat([Buffer.from("FRAME\n"), luma, chroma]);
  const path = resolve(".factory/camera", `${name}.y4m`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, Buffer.concat([Buffer.from(`YUV4MPEG2 W${width} H${height} F10:1 Ip A1:1 C420\n`), ...Array(10).fill(frame)]));
  return path;
}
