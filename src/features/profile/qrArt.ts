// SPDX-License-Identifier: AGPL-3.0-only
// A code cut in lino: a gouge mark for each dark module, rings for the corners. The modules are qrCode.ts's own; readers take
// it because the marks stay dark in the middle of each module, which is where they look, and the corners keep their size.
import { frayed, gouge, type Outline, pathOf, type Point, seeded, turn } from "../../ui/art/cut";
import { qrModules, quietZone } from "./qrCode";

export interface QrArt {
  /** Side of the square both paths lie in, in modules, with the quiet zone. */
  size: number;
  /** The gouge marks. */
  marks: string;
  /** The corners' and the alignment's rings, filled even-odd. */
  rings: string;
}

/** How far each corner of each ring lands off, in modules: the same on every code, so that the corners are a mark of ours. */
const slips = [
  [0.026, 0.033, 0.139, -0.064, -0.101, 0.02, -0.069, 0.075],
  [-0.124, 0.148, 0.05, -0.175, 0.152, -0.146, -0.05, -0.133],
  [-0.086, 0.069, 0.114, -0.114, -0.169, -0.14, 0.009, -0.045],
  [0.043, -0.138, -0.09, -0.187, 0.164, 0.07, -0.026, 0.152],
  [-0.12, -0.079, -0.127, 0.044, 0.01, -0.154, -0.098, 0.037],
  [0.023, 0.117, -0.152, 0.186, -0.129, -0.072, 0.041, -0.199],
  [0.167, -0.177, 0.123, -0.06, -0.174, -0.037, -0.135, -0.141],
  [0.141, 0.034, 0.176, 0.124, 0.007, -0.019, -0.12, -0.122],
  [-0.164, -0.095, -0.172, -0.194, -0.045, 0.045, 0.172, 0.126],
  [-0.003, 0.102, 0.022, 0.009, -0.088, 0.126, -0.165, -0.1],
  [0.103, 0.046, -0.024, 0.199, -0.16, -0.118, 0.143, 0.035],
  [0.014, -0.094, 0.037, -0.171, -0.07, -0.142, -0.178, -0.16],
] as const;

/** An outline whose edge is torn in small steps, `by` modules wide. */
export function torn(outline: Outline, step: number, by: number, random: () => number): Outline {
  return outline.flatMap(([x, y], i) => {
    const [toX, toY] = outline[(i + 1) % outline.length] ?? [x, y];
    const length = Math.hypot(toX - x, toY - y) || 1;
    const steps = Math.max(1, Math.round(length / step));
    return Array.from({ length: steps }, (_, k): Point => {
      const t = k / steps;
      const off = (random() - 0.5) * by;
      return [x + (toX - x) * t + ((toY - y) / length) * off, y + (toY - y) * t - ((toX - x) / length) * off];
    });
  });
}

const wobbly = ([x, y]: Point): Point => frayed(x, y, 0.1, 9);

/** Null when the text is too long for a code. */
export function qrArt(text: string): QrArt | null {
  const grid = qrModules(text);
  if (!grid) return null;
  const count = grid.length;
  const random = seeded(count * 7 + text.length);
  const middle = (x: number, y: number): Point => [quietZone + x + 0.5, quietZone + y + 0.5];

  let used = 0;
  // Square, with corners as round as a knife leaves them.
  const box = ([x, y]: Point, radius: number, back = false): Outline => {
    const slip = slips[used++ % slips.length] ?? slips[0];
    const off = (u: number, v: number, from: 0 | 4) =>
      ((slip[from] ?? 0) * (1 - u) * (1 - v) + (slip[from + 1] ?? 0) * (1 + u) * (1 - v) + (slip[from + 2] ?? 0) * (1 - u) * (1 + v) + (slip[from + 3] ?? 0) * (1 + u) * (1 + v)) / 4;
    const outline = Array.from({ length: 72 }, (_, i): Point => {
      const angle = ((back ? -i : i) / 72) * turn;
      const [c, s] = [Math.cos(angle), Math.sin(angle)];
      const reach = (Math.abs(c) ** 14 + Math.abs(s) ** 14) ** (-1 / 14);
      const [u, v] = [c * reach, s * reach];
      return wobbly([x + radius * u + off(u, v, 0), y + radius * v + off(u, v, 4)]);
    });
    return torn(outline, 0.13, 0.08, random);
  };
  const ring = (at: Point, radius: number, width: number) => [box(at, radius + width / 2), box(at, radius - width / 2, true)];

  const eyes = [[3, 3], [count - 4, 3], [3, count - 4]] as const;
  const alignment = count > 21 ? count - 7 : null;
  // From version 7 there are more alignment patterns; the others are drawn as marks, which readers do not need as rings.
  const rings = eyes.flatMap(([x, y]) => [...ring(middle(x, y), 3, 1.04), box(middle(x, y), 1.52)]);
  if (alignment !== null) rings.push(...ring(middle(alignment, alignment), 1.98, 0.92), box(middle(alignment, alignment), 0.62));

  const marks: Outline[] = [];
  grid.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (!dark || eyes.some(([a, b]) => Math.abs(x - a) < 4 && Math.abs(y - b) < 4)) return;
      if (alignment !== null && Math.abs(x - alignment) < 3 && Math.abs(y - alignment) < 3) return;
      const [atX, atY] = middle(x, y);
      const lies = random() > 0.5;
      const tilt = (random() * 10 - 5) / 57.3;
      const [c, s] = [Math.cos(tilt), Math.sin(tilt)];
      // As full as a mark can be and still be one: thinner, and jsQR (our own scanner) loses a sharp picture of the code.
      const outline = gouge.map(([p, q]): Point => {
        const [u, v] = lies ? [q * 1.14, p * 0.86] : [p * 0.86, q * 1.14];
        return wobbly([atX + u * c - v * s, atY + u * s + v * c]);
      });
      marks.push(torn(outline, 0.13, 0.032, random));
    }),
  );
  return { size: count + 2 * quietZone, marks: pathOf(marks, 2), rings: pathOf(rings, 2) };
}
