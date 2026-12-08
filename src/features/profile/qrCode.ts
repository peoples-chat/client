// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/QRCode.swift, which has the system draw the code: the same
// symbol (bytes, error correction M, a quiet zone of four modules), made here after ISO/IEC 18004.
// Versions 1 to 9: up to 180 bytes. A link to a profile has 87; a password-protected key (NIP-49) has 162.

/** Modules of white around the symbol. */
export const quietZone = 4;

/** For level M: check words of a block, then each group of blocks as [blocks, data words of a block]. */
const versions: readonly (readonly [checks: number, ...groups: (readonly [blocks: number, words: number])[]])[] = [
  [10, [1, 16]],
  [16, [1, 28]],
  [26, [1, 44]],
  [18, [2, 32]],
  [24, [2, 43]],
  [16, [4, 27]],
  [18, [4, 31]],
  [22, [2, 38], [2, 39]],
  [22, [3, 36], [2, 37]],
];

/** Where the alignment patterns' centres are, on both axes, from version 2. */
const alignments: readonly (readonly number[])[] = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
];

const dataWords = ([, ...groups]: (typeof versions)[number]) =>
  groups.reduce((total, [blocks, words]) => total + blocks * words, 0);

/** What says the version, from version 7, with its own check bits (a BCH code, ISO/IEC 18004 annex D). */
export function versionBits(version: number): number {
  let rest = version << 12;
  for (let bit = 17; bit >= 12; bit--) if ((rest >> bit) & 1) rest ^= 0x1f25 << (bit - 12);
  return (version << 12) | rest;
}

const exponents: number[] = [];
for (let value = 1; exponents.length < 255; value = value & 0x80 ? (value << 1) ^ 0x11d : value << 1) exponents.push(value);
const logarithms = new Map(exponents.map((value, power) => [value, power]));

const multiplied = (a: number, b: number): number =>
  a === 0 || b === 0 ? 0 : (exponents[((logarithms.get(a) ?? 0) + (logarithms.get(b) ?? 0)) % 255] ?? 0);

/** The check words of Reed and Solomon. */
function checkWords(data: number[], count: number): number[] {
  let generator = [1];
  for (let power = 0; power < count; power++) {
    const next = [...generator, 0];
    generator.forEach((factor, at) => {
      next[at + 1] = (next[at + 1] ?? 0) ^ multiplied(factor, exponents[power] ?? 0);
    });
    generator = next;
  }
  const rest = [...data, ...Array<number>(count).fill(0)];
  for (let at = 0; at < data.length; at++) {
    const lead = rest[at] ?? 0;
    generator.forEach((factor, offset) => {
      rest[at + offset] = (rest[at + offset] ?? 0) ^ multiplied(factor, lead);
    });
  }
  return rest.slice(data.length);
}

function codeWords(bytes: Uint8Array, version: (typeof versions)[number]): number[] {
  const [checks, ...groups] = version;
  const capacity = dataWords(version);
  const bits: number[] = [];
  const put = (value: number, length: number) => {
    for (let bit = length - 1; bit >= 0; bit--) bits.push((value >> bit) & 1);
  };
  put(0b0100, 4);
  put(bytes.length, 8);
  for (const byte of bytes) put(byte, 8);
  put(0, Math.min(4, capacity * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const data: number[] = [];
  for (let at = 0; at < bits.length; at += 8) data.push(bits.slice(at, at + 8).reduce((word, bit) => word * 2 + bit, 0));
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);

  // The blocks of the second group are a word longer; their last words come after all others.
  const parts: number[][] = [];
  let taken = 0;
  for (const [blocks, words] of groups) {
    for (let block = 0; block < blocks; block++, taken += words) parts.push(data.slice(taken, taken + words));
  }
  const checked = parts.map((part) => checkWords(part, checks));
  const woven = (rows: number[][]) => {
    const longest = Math.max(...rows.map((row) => row.length));
    return Array.from({ length: longest }, (_, at) => rows.flatMap((row) => (at < row.length ? [row[at] ?? 0] : [])))
      .flat();
  };
  return [...woven(parts), ...woven(checked)];
}

const masks: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** What says the level (M is 00) and the mask, with its own check bits. */
export function formatBits(mask: number): number {
  let rest = mask << 10;
  for (let bit = 14; bit >= 10; bit--) if ((rest >> bit) & 1) rest ^= 0x537 << (bit - 10);
  return ((mask << 10) | rest) ^ 0x5412;
}

type Grid = boolean[][];

function penalty(grid: Grid): number {
  const size = grid.length;
  const columns = grid.map((_, x) => grid.map((row) => row[x] ?? false));
  let total = 0;
  let dark = 0;
  for (const line of [...grid, ...columns]) {
    const text = line.map((on) => (on ? "1" : "0")).join("");
    for (const [run] of text.matchAll(/1{5,}|0{5,}/g)) total += run.length - 2;
    total += 40 * [...text.matchAll(/(?=10111010000|00001011101)/g)].length;
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const on = grid[y]?.[x];
      if (on) dark++;
      const isCorner = x + 1 < size && y + 1 < size;
      if (isCorner && on === grid[y]?.[x + 1] && on === grid[y + 1]?.[x] && on === grid[y + 1]?.[x + 1]) total += 3;
    }
  }
  return total + 10 * Math.floor(Math.abs((dark * 20) / (size * size) - 10));
}

/** The modules, row by row, without the quiet zone. `null`: the text is too long. */
export function qrModules(text: string): Grid | null {
  const bytes = new TextEncoder().encode(text);
  // The mode, the length and the end take a byte and a half; whole bytes of text need two.
  const index = versions.findIndex((version) => bytes.length + 2 <= dataWords(version));
  const version = versions[index];
  if (!version) return null;
  const size = 21 + 4 * index;
  const grid: Grid = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const taken: Grid = grid.map((row) => [...row]);
  const set = (x: number, y: number, on: boolean) => {
    const [row, used] = [grid[y], taken[y]];
    if (!row || !used || x < 0 || x >= size) return;
    row[x] = on;
    used[x] = true;
  };

  for (let at = 0; at < size; at++) {
    set(at, 6, at % 2 === 0);
    set(6, at, at % 2 === 0);
  }
  const square = (centreX: number, centreY: number, reach: number, isOn: (distance: number) => boolean) => {
    for (let dy = -reach; dy <= reach; dy++) {
      for (let dx = -reach; dx <= reach; dx++) {
        set(centreX + dx, centreY + dy, isOn(Math.max(Math.abs(dx), Math.abs(dy))));
      }
    }
  };
  const finder = (far: number) => far !== 2 && far !== 4;
  square(3, 3, 4, finder);
  square(size - 4, 3, 4, finder);
  square(3, size - 4, 4, finder);
  const centres = alignments[index] ?? [];
  const last = centres.length - 1;
  centres.forEach((y, row) =>
    centres.forEach((x, column) => {
      // Not where a finder is.
      const isFinder = (row === 0 && column === 0) || (row === 0 && column === last) || (row === last && column === 0);
      if (!isFinder) square(x, y, 2, (far) => far !== 1);
    }),
  );
  if (index >= 6) {
    // Twice: above the finder at the bottom left, and left of the one at the top right.
    const bits = versionBits(index + 1);
    for (let at = 0; at < 18; at++) {
      const on = ((bits >> at) & 1) === 1;
      const [along, across] = [Math.floor(at / 3), size - 11 + (at % 3)];
      set(across, along, on);
      set(along, across, on);
    }
  }

  const drawFormat = (mask: number) => {
    const bits = formatBits(mask);
    const bit = (at: number) => ((bits >> at) & 1) === 1;
    // Around the first finder, past the timing patterns; and once more, split between the other two.
    for (let at = 0; at < 8; at++) {
      set(8, at < 6 ? at : at + 1, bit(at));
      set(size - 1 - at, 8, bit(at));
    }
    for (let at = 8; at < 15; at++) {
      set(at === 8 ? 7 : 14 - at, 8, bit(at));
      set(8, size - 15 + at, bit(at));
    }
    set(8, size - 8, true);
  };
  drawFormat(0);

  const bits = codeWords(bytes, version).flatMap((word) => [7, 6, 5, 4, 3, 2, 1, 0].map((bit) => ((word >> bit) & 1) === 1));
  const free: [x: number, y: number][] = [];
  let up = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    // The timing pattern has a column to itself.
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const y = up ? size - 1 - step : step;
      for (const x of [right, right - 1]) if (!taken[y]?.[x]) free.push([x, y]);
    }
    up = !up;
  }

  let best: { grid: Grid; penalty: number } | null = null;
  for (const [mask, flips] of masks.entries()) {
    drawFormat(mask);
    for (const [at, [x, y]] of free.entries()) {
      const row = grid[y];
      if (row) row[x] = (bits[at] ?? false) !== flips(x, y);
    }
    const score = penalty(grid);
    if (!best || score < best.penalty) best = { grid: grid.map((row) => [...row]), penalty: score };
  }
  return best?.grid ?? null;
}

/** The dark modules as one path, in a square of `size` modules with the quiet zone. */
export function qrPath(text: string): { path: string; size: number } | null {
  const grid = qrModules(text);
  if (!grid) return null;
  const path = grid
    .flatMap((row, y) => row.map((on, x) => (on ? `M${x + quietZone} ${y + quietZone}h1v1h-1z` : "")))
    .join("");
  return { path, size: grid.length + 2 * quietZone };
}
