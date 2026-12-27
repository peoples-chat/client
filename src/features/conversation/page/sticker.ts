// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. What comes to a person is paper: it is laid on like a sticker, from the corner by the sender, and its
// loose end rolls ahead.
import { boxIn, eased, mix, run } from "./motion";

type Point = readonly [number, number];

/** The part of a shape on one side of a line across it. */
export function cutAt(shape: Point[], [nx, ny]: Point, at: number, side: 1 | -1): Point[] {
  const kept: Point[] = [];
  const inside = ([x, y]: Point) => side * (at - (x * nx + y * ny));
  shape.forEach((a, i) => {
    const b = shape[(i + 1) % shape.length] ?? a;
    const [u, v] = [inside(a), inside(b)];
    if (u >= 0) kept.push(a);
    if (u * v < 0) kept.push([mix(a[0], b[0], u / (u - v)), mix(a[1], b[1], u / (u - v))]);
  });
  return kept;
}

const pathOf = (points: Point[]) => (points.length ? `M${points.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L")}Z` : "");
const slant = 0.3;
const drawing = "http://www.w3.org/2000/svg";

export function laySticker(target: HTMLElement, layer: HTMLElement, onDown: () => void): void {
  const first = boxIn(target, layer);
  const ms = Math.min(560, 330 + (first.w + first.h) * 0.5);
  const across: Point = [Math.cos(slant), -Math.sin(slant)];
  const svg = document.createElementNS(drawing, "svg");
  svg.setAttribute("class", "sticker-roll");
  const [back, ridge] = ["sticker-back", "sticker-ridge"].map((name) => {
    const path = document.createElementNS(drawing, "path");
    path.setAttribute("class", name);
    svg.append(path);
    return path;
  });
  layer.append(svg);
  let down = false;
  run((t) => {
    const p = eased(Math.min(1, t / ms));
    if (p > 0.72 && !down) {
      down = true;
      onDown();
    }
    if (p >= 1 || !target.isConnected || !layer.isConnected) {
      target.style.clipPath = "";
      svg.remove();
      return true;
    }
    const { x, y, w, h } = boxIn(target, layer);
    const paper: Point[] = [[0, 0], [w, 0], [w, h], [0, h]];
    // With the room its shadow takes.
    const room: Point[] = [[-14, -14], [w + 14, -14], [w + 14, h + 18], [-14, h + 18]];
    const depths = paper.map(([px, py]) => px * across[0] + py * across[1]);
    const at = mix(Math.min(...depths), Math.max(...depths), p);
    const lying = cutAt(room, across, at, 1);
    target.style.clipPath = `polygon(${lying.map(([px, py]) => `${px.toFixed(1)}px ${py.toFixed(1)}px`).join(",") || "0 0"})`;
    const curl = Math.min(44, h * 0.7) * Math.min(1, p * 5);
    const loose = (to: number) =>
      cutAt(cutAt(paper, across, at, -1), across, at + to, 1).map(([px, py]): Point => {
        const over = 2 * (at - (px * across[0] + py * across[1]));
        return [x + px + over * across[0], y + py + over * across[1]];
      });
    back?.setAttribute("d", pathOf(loose(curl)));
    ridge?.setAttribute("d", pathOf(loose(curl * 0.3)));
    return false;
  });
}
