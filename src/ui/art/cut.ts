// SPDX-License-Identifier: AGPL-3.0-only
// The hand in the drawings: gouge marks and paper people as outlines, with an edge that wavers as if cut by a knife. Plain
// functions of numbers, so that the canvases (LiveArt.tsx), the QR code and the poll draw the same shapes.
export type Point = readonly [number, number];
export type Outline = Point[];

export const turn = Math.PI * 2;

/** The same numbers every time for a seed: a drawing never jumps when it is drawn again. */
export function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const side = 128;
const lattices = [31, 77].map((seed) => {
  const next = seeded(seed);
  return Float32Array.from({ length: side * side }, () => next() * 2 - 1);
}) as [Float32Array, Float32Array];

/** Smooth noise between -1 and 1. */
function noise(lattice: Float32Array, x: number, y: number): number {
  const [i, j] = [Math.floor(x), Math.floor(y)];
  const [u, v] = [x - i, y - j];
  const [s, t] = [u * u * (3 - 2 * u), v * v * (3 - 2 * v)];
  const at = (column: number, row: number) => lattice[((row & (side - 1)) * side) | (column & (side - 1))] ?? 0;
  const top = at(i, j) + (at(i + 1, j) - at(i, j)) * s;
  const bottom = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * s;
  return top + (bottom - top) * t;
}

const waver = (lattice: Float32Array, x: number, y: number) =>
  noise(lattice, x * 0.07, y * 0.07) * 1.05 + noise(lattice, x * 0.15 + 9, y * 0.15) * 0.6 + noise(lattice, x * 0.31, y * 0.31 + 5) * 0.3;

/** Where the knife really went: up to two pixels off, by place. `scale` is how large the drawing is held to the noise. */
export const frayed = (x: number, y: number, by = 1, scale = 1): Point => [
  x + waver(lattices[0], x * scale, y * scale) * by,
  y + waver(lattices[1], x * scale, y * scale) * by,
];

/** One gouge mark, a unit high and wide, pointing up. */
export const gouge: Outline = (
  [
    [0, -0.5, 0.62, -0.3, 0.5, 0.12],
    [0.5, 0.12, 0.4, 0.5, 0, 0.5],
    [0, 0.5, -0.55, 0.42, -0.5, -0.05],
    [-0.5, -0.05, -0.48, -0.4, 0, -0.5],
  ] as const
).flatMap(([fromX, fromY, viaX, viaY, toX, toY]) =>
  Array.from({ length: 5 }, (_, k): Point => {
    const t = k / 5;
    const m = 1 - t;
    return [m * m * fromX + 2 * m * t * viaX + t * t * toX, m * m * fromY + 2 * m * t * viaY + t * t * toY];
  }),
);

export function mark(x: number, y: number, length: number, width: number, degrees: number): Outline {
  const angle = (degrees * Math.PI) / 180;
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const by = Math.min(1, width / 5);
  return gouge.map(([u, v]) => frayed(x + u * width * c - v * length * s, y + u * width * s + v * length * c, by));
}

/** A path of M, L, V, Q and Z as points close enough together to fray. */
function flattened(path: string): Outline {
  const tokens = path.match(/[MLQVZ]|-?[\d.]+/g) ?? [];
  const points: Outline = [];
  let [at, command, x, y] = [0, "", 0, 0];
  const next = () => Number(tokens[at++]);
  const lineTo = (toX: number, toY: number) => {
    const steps = Math.max(1, Math.ceil(Math.hypot(toX - x, toY - y) / 5));
    for (let k = 1; k <= steps; k++) points.push([x + ((toX - x) * k) / steps, y + ((toY - y) * k) / steps]);
    [x, y] = [toX, toY];
  };
  while (at < tokens.length) {
    if (/[MLQVZ]/.test(tokens[at] ?? "")) command = tokens[at++] ?? "";
    if (command === "Z") continue;
    if (command === "M") {
      [x, y] = [next(), next()];
      points.push([x, y]);
      command = "L";
    } else if (command === "L") {
      lineTo(next(), next());
    } else if (command === "V") {
      lineTo(x, next());
    } else {
      const [viaX, viaY, toX, toY] = [next(), next(), next(), next()];
      for (let k = 1; k <= 6; k++) {
        const t = k / 6;
        const m = 1 - t;
        points.push([m * m * x + 2 * m * t * viaX + t * t * toX, m * m * y + 2 * m * t * viaY + t * t * toY]);
      }
      [x, y] = [toX, toY];
    }
  }
  return points;
}

/** Two arms as one band along `line`, round at the hands. */
function band(line: Outline, radius: number): Outline {
  const above: Outline = [];
  const below: Outline = [];
  line.forEach(([x, y], k) => {
    const [fromX, fromY] = line[Math.max(0, k - 1)] ?? [x, y];
    const [toX, toY] = line[Math.min(line.length - 1, k + 1)] ?? [x, y];
    const length = Math.hypot(toX - fromX, toY - fromY) || 1;
    const [nx, ny] = [(-(toY - fromY) / length) * radius, ((toX - fromX) / length) * radius];
    above.push([x - nx, y - ny]);
    below.unshift([x + nx, y + ny]);
  });
  const hand = (point: Point | undefined, way: 1 | -1): Outline =>
    [1, 2, 3, 4, 5].map((k) => {
      const t = (Math.PI * k) / 6;
      return [(point?.[0] ?? 0) + way * radius * Math.sin(t), (point?.[1] ?? 0) - way * radius * Math.cos(t)];
    });
  return [...above, ...hand(line.at(-1), 1), ...below, ...hand(line[0], -1)];
}

const round = (x: number, y: number, radius: number, steps = 28): Outline =>
  Array.from({ length: steps }, (_, k) => [x + radius * Math.cos((k / steps) * turn), y + radius * Math.sin((k / steps) * turn)]);

/** The height of the hands along a chain, in people: 0 is the first one's middle, up is positive. */
export type Wave = (at: number) => number;

/** The logo's: the joined arms are one unbroken wave, a radio's. */
export const logoWave: Wave = (at) => 0.34 * Math.sin(Math.PI * at);
/** The same wave on its way along the arms. */
export const rolling =
  (turns: number, height = 0.17): Wave =>
  (at) =>
    height * Math.sin(Math.PI * at - turn * turns);

/** The body in units of a hundredth of the space between two people, its middle on the arms at (0, `rise`). */
function body(height: (x: number) => number): string {
  const d = height(0);
  const f = (n: number) => n.toFixed(2);
  const [right, left] = [height(17.5), height(-17.5)];
  return `M0 ${f(d)}L17.5 ${f(right)}Q16.5 ${f((right - d) * 0.4 + 13 + 0.8 * d)} 19.5 ${f(27 + 0.6 * d)}L36 88Q37 94 31 95L16 97Q11 97 10 92L0 ${f(54 + 0.35 * d)}L-10 92Q-11 97 -16 97L-31 95Q-37 94 -36 88L-19.5 ${f(27 + 0.6 * d)}Q-16.5 ${f((left - d) * 0.4 + 13 + 0.8 * d)} -17.5 ${f(left)}Z`;
}

/**
 * The person at place `index` of a chain, as outlines that overlap: fill them together. (x, y) is the middle of their
 * shoulders when no arm is up, `apart` the space to the next one.
 */
export function person(index: number, x: number, y: number, apart: number, wave: Wave, fray = 1): Outline[] {
  const unit = apart / 100;
  const height = (across: number) => -wave(index + across / 100) * 100;
  const d = height(0);
  const f = (n: number) => n.toFixed(2);
  const top = (across: number) => height(across) - 8.25 * Math.sqrt(1 + ((height(across + 1) - height(across - 1)) / 2) ** 2);
  const place = (outline: Outline): Outline => outline.map(([u, v]) => frayed(x + u * unit, y + v * unit, fray));
  const arms = Array.from({ length: 27 }, (_, k): Point => {
    const across = (k / 26 - 0.5) * 100;
    return [across, height(across)];
  });
  const neck = (s: 1 | -1) =>
    flattened(
      `M${-s * 3} ${f(d - 36)}L${s * 7.5} ${f(d - 36)}V${f(top(s * 7.5) - 7)}Q${s * 7.8} ${f(top(s * 8))} ${s * 15} ${f(top(s * 15) + 0.4)}L${s * 15} ${f(height(s * 15))}L${-s * 3} ${f(d + 6)}Z`,
    );
  return [band(arms, 8.25), neck(-1), neck(1), round(0, d - 51, 19), flattened(body(height))].map(place);
}

/** The points of an outline at `count` even steps, so that two outlines can become each other. */
function evenly(outline: Outline, count: number): Outline {
  const closed = [...outline, outline[0] ?? [0, 0]];
  const lengths = [0];
  for (let i = 1; i < closed.length; i++) {
    const [[x, y], [toX, toY]] = [closed[i - 1] ?? [0, 0], closed[i] ?? [0, 0]];
    lengths.push((lengths[i - 1] ?? 0) + Math.hypot(toX - x, toY - y));
  }
  let at = 0;
  return Array.from({ length: count }, (_, k) => {
    const along = ((lengths.at(-1) ?? 0) * k) / count;
    while ((lengths[at + 1] ?? Infinity) < along) at++;
    const [[x, y], [toX, toY]] = [closed[at] ?? [0, 0], closed[at + 1] ?? [0, 0]];
    const t = (along - (lengths[at] ?? 0)) / ((lengths[at + 1] ?? 0) - (lengths[at] ?? 0) || 1);
    return [x + (toX - x) * t, y + (toY - y) * t];
  });
}

const within = (value: number, from: number, to: number) => Math.max(0, Math.min(1, (value - from) / (to - from)));
const eased = (value: number, from: number, to: number) => {
  const t = within(value, from, to);
  return t * t * (3 - 2 * t);
};
/** Goes a little too far and settles. */
const sprung = (value: number, from: number, to: number) => {
  const t = within(value, from, to);
  return t <= 0 ? 0 : t >= 1 ? 1 : 1 + 2.2 * (t - 1) ** 3 + 1.2 * (t - 1) ** 2;
};

const bodyPoints = 64;

/**
 * From a gouge mark (`grown` 0) to a person of a chain (1): the mark stretches up and splits into legs, the head comes out,
 * and the arms reach for the next hand.
 */
export function growing(index: number, x: number, y: number, apart: number, grown: number): Outline[] {
  if (grown <= 0) return [mark(x, y + 4, 11, 3.6, 0)];
  const unit = apart / 100;
  const tall = eased(grown, 0, 0.4);
  const legs = eased(grown, 0.18, 0.62);
  const arms = sprung(grown, 0.45, 1);
  const head = sprung(grown, 0.34, 0.8);
  const rise = 34 * Math.min(1, Math.max(0, arms));
  const height = (across: number) => -rise * Math.sin(Math.PI * (index + across / 100));
  const d = height(0);
  const place = (outline: Outline): Outline => outline.map(([u, v]) => frayed(x + u * unit, y + v * unit, 0.42, 2.2));

  const [width, length] = [3.6 / unit, 11 / unit];
  const full = length + (100 - length) * tall;
  const middle = 17 + 30 * tall;
  const asMark = evenly(gouge.map(([u, v]): Point => [u * width * (1 + 0.9 * tall), middle + v * full]), bodyPoints);
  const asBody = evenly(flattened(body(height)), bodyPoints);
  const parts: Outline[] = [
    asBody.map(([u, v], k) => {
      const [fromU, fromV] = asMark[k] ?? [0, 0];
      return [fromU + (u - fromU) * legs, fromV + (v - fromV) * legs];
    }),
  ];
  if (head > 0) {
    const up = d - 51 * head + 6 * (1 - Math.min(1, head));
    const neck = 6.5 * Math.min(1, head);
    parts.push(round(0, up, 19 * head, 20), [
      [-neck, up],
      [neck, up],
      [neck + 6 * legs, d + 3],
      [-neck - 6 * legs, d + 3],
    ]);
  }
  if (arms > 0) {
    const line = Array.from({ length: 21 }, (_, k): Point => {
      const across = (k / 10 - 1) * 50 * arms;
      return [across, height(across)];
    });
    parts.push(band(line, 8.25 * Math.min(1, 0.5 + arms * 0.5)));
  }
  return parts.map(place);
}

/** All the same way round, so that outlines which overlap are filled and do not cut each other out. */
export function oneWay(outline: Outline): Outline {
  let area = 0;
  outline.forEach(([x, y], i) => {
    const [toX, toY] = outline[(i + 1) % outline.length] ?? [x, y];
    area += x * toY - toX * y;
  });
  return area < 0 ? [...outline].reverse() : outline;
}

/** Outlines as one SVG path. */
export const pathOf = (outlines: Outline[], digits = 1): string =>
  outlines.map(oneWay).map((outline) => `M${outline.map(([x, y]) => `${Number(x.toFixed(digits))} ${Number(y.toFixed(digits))}`).join("L")}Z`).join("");
