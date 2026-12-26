// SPDX-License-Identifier: AGPL-3.0-only
// `node design/print/edges.ts`: draws the printed look's masks into src/styles/print/: the edges of ink and of cut paper, the
// stamps with their patterns, and the paper's grain. The app only tints them (src/styles/print.css): an SVG filter on every
// bubble would make a long conversation slow, and a mask is painted once.
import { mkdirSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const out = join(import.meta.dirname, "../../src/styles/print");
/** Pixels of a mask to one of the page, enough for a phone's screen. */
const density = 3;

const random = (seed: number) => () => {
  seed = (Math.imul(seed ^ (seed >>> 15), 2246822519) + 0x6d2b79f5) | 0;
  return ((seed ^ (seed >>> 13)) >>> 0) / 4294967296;
};
const f = (n: number) => n.toFixed(1);

/** The gouge mark everything is built from. */
const seed = (x: number, y: number, l: number, w: number, turn = 0) =>
  `<path transform="translate(${f(x)} ${f(y)}) rotate(${f(turn)})" d="M0 ${f(-l / 2)}Q${f(w * 0.62)} ${f(-l * 0.3)} ${f(w * 0.5)} ${f(l * 0.12)}Q${f(w * 0.4)} ${f(l / 2)} 0 ${f(l / 2)}Q${f(-w * 0.55)} ${f(l * 0.42)} ${f(-w * 0.5)} ${f(-l * 0.05)}Q${f(-w * 0.48)} ${f(-l * 0.4)} 0 ${f(-l / 2)}Z"/>`;
const times = (n: number, draw: (i: number) => string) => Array.from({ length: n }, (_, i) => draw(i)).join("");
const ring = (n: number, turn: number, radius: number, l: () => number, w: number) =>
  times(n, (i) => {
    const angle = i * (360 / n) + turn;
    const a = (angle * Math.PI) / 180;
    return seed(50 + radius * Math.sin(a), 50 - radius * Math.cos(a), l(), w, angle);
  });

/** The stamps' patterns, in a box of 100. src/ui/stamp.ts names them in this order. */
const patterns: Record<string, (r: () => number) => string> = {
  moons: (r) =>
    times(3, (i) =>
      times(3, (j) => `<path transform="translate(${20 + i * 30} ${20 + j * 30}) rotate(${((i + j) % 2) * 180 + r() * 10 - 5}) scale(${1 + r() * 0.1})" d="M-6 -12Q11 -11 11 0Q11 11 -6 12Q-8 0 -6 -12Z"/>`),
    ),
  seeds: (r) => times(5, (i) => times(3, (j) => seed(14 + i * 18, 20 + j * 30, 24 + r() * 4, 9, r() * 8 - 4))),
  burst: (r) => ring(18, 0, 39, () => 19 + r() * 4, 8) + ring(9, 10, 16, () => 17, 7.5),
  weave: (r) =>
    times(4, (i) =>
      times(4, (j) => {
        const lies = (i + j) % 2 === 1;
        return [-6, 0, 6].map((o) => seed(17 + i * 22 + (lies ? 0 : o), 17 + j * 22 + (lies ? o : 0), 19 + r() * 2, 4.6, lies ? 90 : 0)).join("");
      }),
    ),
  gems: () => times(2, (i) => times(2, (j) => `<g transform="translate(${29 + i * 42} ${29 + j * 42})"><path d="M-3 -19L-3 18L-17 1Z"/><path d="M3 -18L3 19L17 -1Z"/></g>`)),
  ripple: (r) =>
    [11, 23, 35, 47]
      .map((radius, k) =>
        times(5 + k * 5, (i) => {
          const t = (i / (5 + k * 5)) * Math.PI * 2 + k * 0.3;
          return seed(50 + radius * Math.cos(t), 50 + radius * Math.sin(t), 11 + r() * 2, 5.5, (t * 180) / Math.PI);
        }),
      )
      .join(""),
  dots: (r) => times(3, (i) => times(3, (j) => `<ellipse cx="${21 + i * 29 + r() * 2}" cy="${21 + j * 29 + r() * 2}" rx="${11 + r() * 1.6}" ry="${11 + r() * 1.6}"/>`)),
  comb: (r) =>
    times(4, (j) => `<path fill="none" stroke="#000" stroke-width="6" stroke-linecap="round" d="M10 ${22 + j * 21}H90"/>${times(5, (i) => seed(18 + i * 16 + (j % 2) * 5, 14 + j * 21, 14, 6))}`),
};

/** A postage stamp's edge, in a box of 100. */
function perforation(): string {
  const [holes, radius] = [7, 3.7];
  const gap = (100 / holes - 2 * radius) / 2;
  const side = (dx: number, dy: number) =>
    `l${dx * gap} ${dy * gap}a${radius} ${radius} 0 0 0 ${dx * 2 * radius} ${dy * 2 * radius}l${dx * gap} ${dy * gap}`.repeat(holes);
  return `M0 0${side(1, 0)}${side(0, 1)}${side(-1, 0)}${side(0, -1)}Z`;
}

/** Ink that thins out towards its rim: random grain, cut higher the closer it is to the edge, inside a straight outline. */
const ink = (scale: number, fade: number, grain: number, rim: number) =>
  `<filter id="ink" x="-3%" y="-3%" width="106%" height="106%"><feTurbulence baseFrequency=".07" numOctaves="3" seed="4"/><feDisplacementMap in="SourceGraphic" scale="${scale}" xChannelSelector="R" yChannelSelector="G" result="s"/><feGaussianBlur in="s" stdDeviation="${fade}" result="ramp"/><feTurbulence type="fractalNoise" baseFrequency="${grain}" numOctaves="3" seed="8" result="n"/><feComposite in="ramp" in2="n" operator="arithmetic" k2=".5" k3=".62"/><feColorMatrix values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 14 -8.8" result="m"/><feComposite in="s" in2="m" operator="in" result="w"/><feMorphology in="s" operator="erode" radius="${rim}" result="core"/><feMerge><feMergeNode in="w"/><feMergeNode in="core"/></feMerge></filter>`;
/** Paper cut by hand: a longer, softer line. The noise is darker than its middle and moves everything a little, which is taken back. */
const paper = `<filter id="paper" x="-8%" y="-8%" width="116%" height="116%"><feTurbulence baseFrequency=".045 .05" numOctaves="3" seed="7"/><feDisplacementMap in="SourceGraphic" scale="2.6" xChannelSelector="R" yChannelSelector="G" result="d"/><feOffset in="d" dx="-0.8" dy="-0.8"/></filter>`;
const rough = `<filter id="rough" x="-25%" y="-25%" width="150%" height="150%"><feTurbulence baseFrequency=".07" numOctaves="3" seed="4"/><feDisplacementMap in="SourceGraphic" scale="2.3" xChannelSelector="R" yChannelSelector="G"/></filter>`;

const print = ink(0.7, 1.25, 0.34, 3.2);
/** With `room` for an edge that wanders outwards. */
const box = (filter: string, id: string, radius: number, width = 240, height = 160, room = 1) => ({
  width,
  height,
  svg: `<defs>${filter}</defs><rect x="${room}" y="${room}" width="${width - 2 * room}" height="${height - 2 * room}" rx="${radius}" filter="url(#${id})"/>`,
});

const masks: Record<string, { width: number; height: number; svg: string }> = {
  "ink-5": box(print, "ink", 5),
  "ink-8": box(print, "ink", 8),
  "ink-12": box(print, "ink", 12),
  "ink-dot": box(ink(0.5, 1, 0.38, 2.8), "ink", 11, 24, 24),
  "paper-5": box(paper, "paper", 5, 240, 160, 1.8),
  "paper-10": box(paper, "paper", 10, 240, 160, 1.8),
  // Across the whole width of the screen: torn at the top and the bottom, and no sides.
  "paper-bar": { width: 240, height: 160, svg: `<defs>${paper}</defs><rect x="-30" y="1.8" width="300" height="156.4" filter="url(#paper)"/>` },
  "stamp-seal": { width: 100, height: 100, svg: `<defs>${ink(0.8, 1.25, 0.34, 3.4)}</defs><circle cx="50" cy="50" r="49" filter="url(#ink)"/>` },
  "stamp-ink": { width: 82, height: 82, svg: `<defs>${ink(0.8, 1.25, 0.34, 3.4)}</defs><rect x="1" y="1" width="80" height="80" filter="url(#ink)"/>` },
  "stamp-paper": { width: 100, height: 100, svg: `<path d="${perforation()}"/>` },
  ...Object.fromEntries(
    Object.entries(patterns).map(([name, draw]) => [`pattern-${name}`, { width: 100, height: 100, svg: `<defs>${rough}</defs><g filter="url(#rough)">${draw(random(7))}</g>` }]),
  ),
};

/** The gouge marks of the welcome's and a call's backgrounds, and the fairy lights of the radio, tile by tile. */
const strip = (width: number, height: number, body: string) => ({ width, height, svg: `<defs>${rough}</defs><g filter="url(#rough)">${body}</g>` });
const sway = (x: number) => 4 * Math.sin((x / 200) * 2 * Math.PI);
masks["lights-line"] = strip(200, 40, `<path fill="none" stroke="#000" stroke-width="3" d="M${times(45, (i) => `${i ? "L" : ""}${i * 5 - 10} ${f(8 + sway(i * 5 - 10))}`)}"/>`);
masks["lights-bulbs"] = strip(200, 40, times(10, (i) => seed(10 + i * 20, 22 + sway(10 + i * 20), 19, 9.5, Math.cos(((10 + i * 20) / 200) * 2 * Math.PI) * 6)));

const work = join(tmpdir(), `peoples-chat-print-${process.pid}`);
mkdirSync(work, { recursive: true });
mkdirSync(out, { recursive: true });
const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const page = await browser.newPage({ viewport: { width: 600, height: 600 }, deviceScaleFactor: density });
const webp = (from: string, to: string, ...options: string[]) => {
  const { status, stderr } = spawnSync("magick", [from, ...options, join(out, to)]);
  if (status !== 0) throw new Error(`${to}: ${stderr}`);
};
for (const [name, { width, height, svg }] of Object.entries(masks)) {
  await page.setContent(`<body style="margin:0"><svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" style="display:block">${svg}</svg>`);
  const file = join(work, `${name}.png`);
  await page.locator("svg").screenshot({ path: file, omitBackground: true });
  webp(file, `${name}.webp`, "-define", "webp:lossless=true", "-define", "webp:method=6");
}
// The grain repeats without a seam: the noise is stitched to the tile.
const tile = 360;
await page.setContent(
  `<body style="margin:0"><svg width="${tile}" height="${tile}" style="display:block"><filter id="g" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB"><feTurbulence type="fractalNoise" baseFrequency="${18 / tile} ${24 / tile}" numOctaves="5" seed="11" stitchTiles="stitch" result="n"/><feDiffuseLighting in="n" surfaceScale="1.5" diffuseConstant="1" lighting-color="#fff"><feDistantLight azimuth="235" elevation="62"/></feDiffuseLighting></filter><rect width="${tile}" height="${tile}" filter="url(#g)"/></svg>`,
);
const grain = join(work, "grain.png");
await page.locator("svg").screenshot({ path: grain });
await browser.close();
// How far each spot is below the paper's own tone becomes how much shade lies on it.
webp(grain, "grain.webp", "-colorspace", "Gray", "-resize", "50%", "-normalize", "-negate", "-evaluate", "multiply", "0.028", "-write", "mpr:a", "+delete", "-size", `${(tile * density) / 2}x${(tile * density) / 2}`, "xc:#4a2f1c", "mpr:a", "-alpha", "off", "-compose", "CopyOpacity", "-composite", "-quality", "60", "-define", "webp:alpha-quality=70");
rmSync(work, { recursive: true });
