// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. The page behind the messages: a pattern of the brand's with its marks at their slimmest, in a solid
// ink a shade off the page's own colour. Where a message lands a wave runs out from its outline: the marks grow a little as it
// reaches them and shrink again behind it. Near or far is only big or small, never fainter (docs/brand.md).
//
// Paper, ink and messages are one sheet, so the pattern lies in the page itself and goes wherever the messages go. The canvas
// is a window on that page, a good deal taller than the screen, and is moved on when the reader scrolls near its end.
import { frayed, mark, type Outline, type Point } from "../../../ui/art/cut";
import { boxIn, type Box, calm, clamp } from "./motion";

export type GroundKind = "direct" | "group" | "radio";

interface Mark {
  x: number;
  y: number;
  /** Degrees. */
  turn: number;
}
interface Pattern {
  /** From one row of marks to the next. */
  gap: number;
  row: (k: number, width: number, marks: Mark[]) => void;
  shape: "moon" | "cut";
}
interface Wave {
  target: HTMLElement;
  at: number;
  box: Box | null;
  radius: number;
  strength: number;
}

/** A mark's length and half its width, at rest and where a wave is at its highest. */
const rest = { length: 5.2, width: 1.5 };
const peak = { length: 11.5, width: 3.9 };
const wave = { ms: 3600, wide: 104, reach: 640 };
/** Room kept clear around words that stand on the page itself. */
const clear = 10;

/** The same chance for the same place every time: the page is drawn again piece by piece while it is scrolled. */
export function chance(k: number, i: number, n: number): number {
  let h = Math.imul(k + 9973, 374761393) + Math.imul(i + 61, 668265263) + Math.imul(n, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export const patterns: Record<GroundKind, Pattern> = {
  // Half moons, facing left and right by turns.
  direct: {
    gap: 37,
    shape: "moon",
    row(k, width, marks) {
      for (let i = 0, x = 12; x < width + 16; x += 34, i++) {
        marks.push({
          x: x + chance(k, i, 1) * 2 - 1,
          y: k * 37 + 10 + chance(k, i, 2) * 2 - 1,
          turn: (k & 1) * 180 + chance(k, i, 3) * 10 - 5,
        });
      }
    },
  },
  // Meadow: cuts every way.
  group: {
    gap: 25.8,
    shape: "cut",
    row(k, width, marks) {
      for (let i = 0, x = (k & 1) * 15; x < width + 14; x += 30, i++) {
        marks.push({ x: x + chance(k, i, 1) * 11 - 5.5, y: k * 25.8 + 8 + chance(k, i, 2) * 9 - 4.5, turn: chance(k, i, 3) * 180 });
      }
    },
  },
  // Rain.
  radio: {
    gap: 30,
    shape: "cut",
    row(k, width, marks) {
      for (let i = 0, x = (k & 1) * 9; x < width + 10; x += 18, i++) {
        marks.push({ x: x + chance(k, i, 1) * 2, y: k * 30 + 6 + chance(k, i, 2) * 2, turn: 20 + chance(k, i, 3) * 7 - 3.5 });
      }
    },
  },
};

/** How far a place is from a message's outline; less than nothing inside it. */
export function distanceTo(x: number, y: number, box: Box, corner = 5): number {
  const dx = Math.abs(x - box.x - box.w / 2) - box.w / 2 + corner;
  const dy = Math.abs(y - box.y - box.h / 2) - box.h / 2 + corner;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - corner;
}

const moon: Outline = (
  [
    [-6, -12, 11, -11, 11, 0],
    [11, 0, 11, 11, -6, 12],
    [-6, 12, -8, 0, -6, -12],
  ] as const
).flatMap(([fromX, fromY, viaX, viaY, toX, toY]) =>
  Array.from({ length: 5 }, (_, k): Point => {
    const [t, m] = [k / 5, 1 - k / 5];
    return [m * m * fromX + 2 * m * t * viaX + t * t * toX - 1.5, m * m * fromY + 2 * m * t * viaY + t * t * toY];
  }),
);

/** The outline of one mark: a half moon, or the gouge mark everything else is made of. */
function outlineOf(shape: Pattern["shape"], { x, y, turn }: Mark, grown: number): Outline {
  if (shape === "cut") {
    return mark(x, y, rest.length + (peak.length - rest.length) * grown, rest.width + (peak.width - rest.width) * grown, turn);
  }
  const size = 0.2 + 0.36 * grown;
  const angle = (turn * Math.PI) / 180;
  const [c, s] = [Math.cos(angle) * size, Math.sin(angle) * size];
  return moon.map(([u, v]) => frayed(x + u * c - v * s, y + u * s + v * c, 0.18 + 0.32 * grown));
}

/** What stands on the page itself. No mark goes behind it. */
const words =
  ".timeline-date, .timeline-unread, .message-system, .message-operation, .message-emoji, .message-failed, .message-radio-note, .message-waiting, .message-bubble-waiting, .timeline-row-failed, .timeline-sheet > :not(.timeline-ground, .timeline-rows)";

export interface Ground {
  /** Measures again and draws what is not there yet. */
  draw(): void;
  /** A message landed. */
  ripple(target: HTMLElement): void;
  setKind(kind: GroundKind): void;
  stop(): void;
}

export function createGround(scroller: HTMLElement, content: HTMLElement, canvas: HTMLCanvasElement, first: GroundKind): Ground {
  let kind = first;
  let marks: Mark[] = [];
  let waves: Wave[] = [];
  let shown = { key: "", from: 0, height: 0 };
  let going = false;
  let stopped = false;
  let opened = "";
  let zeroAt = 0;
  let strip: [number, number] | null = null;
  /** The row the pattern is held by, and where it is in the pattern: older messages that come above it move neither. */
  let held: { row: Element; at: number } | null = null;

  function origin(): number {
    const rows = content.querySelector(".timeline-rows");
    const topOf = (row: Element) => row.getBoundingClientRect().top - content.getBoundingClientRect().top;
    const now = held?.row.isConnected ? topOf(held.row) - held.at : 0;
    const row = rows?.lastElementChild;
    if (row && row !== held?.row) held = { row, at: topOf(row) - now };
    return now;
  }

  function draw(now = performance.now()): void {
    const context = canvas.getContext("2d");
    if (stopped || !context) return;
    const zero = (zeroAt = origin());
    const width = content.offsetWidth;
    const seen = scroller.clientHeight;
    const pattern = patterns[kind];
    const density = Math.min(3, devicePixelRatio || 1);
    const height = Math.ceil(seen * 2.2);
    // In the pattern's own measure.
    const top = scroller.scrollTop - zero;
    const ink = getComputedStyle(canvas).color;
    const key = [kind, ink, width, height, density, content.childElementCount, content.querySelector(".timeline-rows")?.childElementCount].join();
    const fresh = key !== shown.key || top - 190 < shown.from || top + seen + 30 > shown.from + height;
    if (fresh) {
      const from = Math.round(top - 190 - (height - seen - 220) / 2);
      shown = { key, from, height };
      const [w, h] = [Math.round(width * density), Math.round(height * density)];
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        canvas.style.height = `${height}px`;
      }
      const all: Mark[] = [];
      for (let k = Math.floor((from - 20) / pattern.gap); k * pattern.gap < from + height + 20; k++) pattern.row(k, width, all);
      const taken = [...content.querySelectorAll<HTMLElement>(words)].map((element) => boxIn(element, content));
      marks = all.filter(({ x, y }) => !taken.some((box) => distanceTo(x, y + zero, box, 0) < clear));
    }
    canvas.style.top = `${shown.from + zero}px`;
    // The page's own grain goes with it.
    content.style.setProperty("--grain-at", `${zero % 360}px`);
    openPage();
    const had = waves.length > 0;
    waves = waves.filter(({ at, target }) => now - at < wave.ms && target.isConnected);
    if (!fresh && !had) return;

    for (const one of waves) {
      const box = boxIn(one.target, content);
      const p = clamp((now - one.at) / wave.ms, 0, 1);
      one.box = { ...box, y: box.y - zero };
      // It sets off fast and slows down until it is gone.
      one.radius = (wave.reach + wave.wide) * (1 - (1 - p) ** 2.6) - wave.wide * 0.5;
      one.strength = 1 - p ** 3;
    }
    // While a wave runs only the part in sight is drawn; all of it again when it is over.
    let [low, high] = [shown.from, shown.from + height];
    if (!fresh && waves.length > 0) {
      const now: [number, number] = [top - 190, top + seen + 20];
      const last = strip ?? now;
      [low, high] = [Math.max(low, Math.min(now[0], last[0])), Math.min(high, Math.max(now[1], last[1]))];
      strip = now;
    } else strip = null;
    // Filling closes the outlines. `closePath` goes over all there is so far, for every mark: half a second on a slow device.
    const path = new Path2D();
    for (const one of marks) {
      if (one.y < low - 14 || one.y > high + 14) continue;
      let grown = 0;
      for (const { box, radius, strength } of waves) {
        if (!box) continue;
        const distance = distanceTo(one.x, one.y, box);
        const place = ((distance - radius) / wave.wide) * 2;
        if (distance <= -6 || Math.abs(place) >= 1) continue;
        const near = 1 - 0.75 * clamp(distance / wave.reach, 0, 1);
        grown = Math.max(grown, ((1 + Math.cos(place * Math.PI)) / 2) * near * strength);
      }
      outlineOf(pattern.shape, one, grown).forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
    }
    context.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, (-shown.from * canvas.height) / height);
    context.save();
    context.beginPath();
    context.rect(0, low, width, high - low);
    context.clip();
    context.clearRect(0, low, width, high - low);
    context.fillStyle = ink;
    context.fill(path);
    context.restore();
  }

  /** The grain of everything else lies still, and leaves out where the page moves. */
  function openPage() {
    const { left, top, right, bottom, width } = scroller.getBoundingClientRect();
    const [w, h] = [innerWidth, innerHeight];
    const edge = `0 0,${w}px 0,${w}px ${h}px,0 ${h}px,0 0`;
    const hole = `${left}px ${top}px,${right}px ${top}px,${right}px ${bottom}px,${left}px ${bottom}px,${left}px ${top}px`;
    const next = width > 0 ? `polygon(evenodd,${edge},${hole})` : "none";
    if (next === opened) return;
    opened = next;
    document.documentElement.style.setProperty("--page-hole", next);
  }

  const go = (now: number) => {
    draw(now);
    if (waves.length > 0 && !stopped) requestAnimationFrame(go);
    else going = false;
  };
  const again = () => draw();
  /** The page takes its pattern along by itself; more of it is drawn only near the end of what is there. */
  const scrolled = () => {
    const top = scroller.scrollTop - zeroAt;
    if (top - 190 < shown.from || top + scroller.clientHeight + 30 > shown.from + shown.height) draw();
  };
  scroller.addEventListener("scroll", scrolled, { passive: true });
  const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(again);
  sizes?.observe(scroller);
  sizes?.observe(content);
  // The theme, the radio's night and a group's green change the ink.
  const themed = typeof MutationObserver === "undefined" ? null : new MutationObserver(again);
  themed?.observe(document.documentElement, { attributeFilter: ["data-theme"] });
  const dark = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
  dark?.addEventListener?.("change", again);

  return {
    draw: again,
    ripple(target) {
      if (calm() || stopped) return;
      waves.push({ target, at: performance.now(), box: null, radius: 0, strength: 0 });
      if (going) return;
      going = true;
      requestAnimationFrame(go);
    },
    setKind(next) {
      kind = next;
      draw();
    },
    stop() {
      stopped = true;
      document.documentElement.style.removeProperty("--page-hole");
      scroller.removeEventListener("scroll", scrolled);
      sizes?.disconnect();
      themed?.disconnect();
      dark?.removeEventListener?.("change", again);
    },
  };
}
