// SPDX-License-Identifier: AGPL-3.0-only
// Drawings that move, on canvases: people whose joined arms are a wave. For the eye alone, always beside words that say it.
import { useEffect, useRef } from "react";
import { type Outline, growing, mark, oneWay, person, rolling, seeded, turn, type Wave } from "./cut";

/** What a drawing gets on each frame. `colour` reads a role of the design where the canvas stands. */
export interface Frame {
  context: CanvasRenderingContext2D;
  width: number;
  height: number;
  /** Since it came on. */
  seconds: number;
  colour: (role: string) => string;
  /** The person asked for less motion: draw it at rest. */
  still: boolean;
}
/** Draws one frame. True when nothing will change until its props do, so that no frame is spent on it. */
export type Drawing = (frame: Frame) => boolean | undefined;

function trace(path: Path2D, outline: Outline): void {
  oneWay(outline).forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
  path.closePath();
}

const filled = (outlines: Outline[]): Path2D => {
  const path = new Path2D();
  for (const outline of outlines) trace(path, outline);
  return path;
};

interface Chain {
  count: number;
  apart: number;
  /** The first one's middle, and the height of the shoulders. */
  x: number;
  y: number;
  wave: Wave;
  colours: string[];
  shadow?: boolean;
}

/** People holding hands, each folded down the middle: the right half lies in shade. */
export function drawChain(context: CanvasRenderingContext2D, { count, apart, x, y, wave, colours, shadow = true }: Chain): void {
  const people = Array.from({ length: count }, (_, i) => ({
    middle: x + i * apart,
    path: filled(person(i, x + i * apart, y, apart, wave)),
    colour: colours[i % colours.length] ?? "",
  }));
  if (shadow) {
    const all = new Path2D();
    for (const { path } of people) all.addPath(path);
    context.save();
    const scale = context.getTransform().a;
    context.shadowColor = "rgb(0 0 0 / 0.3)";
    context.shadowBlur = 3 * scale;
    context.shadowOffsetY = 2.5 * scale;
    context.fillStyle = colours[0] ?? "";
    context.fill(all);
    context.restore();
  }
  for (const { middle, path, colour } of people) {
    context.fillStyle = colour;
    context.fill(path);
    context.save();
    context.beginPath();
    context.rect(middle, -999, apart * 0.6, 2999);
    context.clip();
    context.fillStyle = `color-mix(in srgb, ${colour} 88%, black)`;
    context.fill(path);
    context.restore();
  }
}

/** The welcome: a row of people waving, and the wave going on above them. */
export const welcoming: Drawing = ({ context, width, height, seconds, colour }) => {
  const turns = seconds / 3;
  // A low window has smaller people, not people without heads.
  const apart = Math.min(Math.max(116, Math.min(150, width / 3)), height / 1.95);
  const random = seeded(4);
  // Their feet stand just above the paper below.
  const floor = height - apart * 1.03;
  const marks = new Path2D();
  const rows = 10 + Math.max(0, Math.round((floor - 320) / 42));
  for (let k = 0; k < rows; k++) {
    // Slimmer and smaller towards the edge, never fainter.
    const size = 0.4 + 0.6 * Math.min(1, (k + 1) / 7);
    const y = floor - 250 + (k - rows + 10) * 42;
    const rise = apart * 0.17 * size;
    for (let i = -1; i < width / 29 + 1; i++) {
      const x = (i + (k % 2) / 2) * 29 + random() * 3;
      const phase = (Math.PI * x) / apart - turn * (turns + (k - rows + 4) * 0.05);
      const slope = ((-rise * Math.PI) / apart) * Math.cos(phase) * 57.3;
      trace(marks, mark(x, y - rise * Math.sin(phase), 29 * size, 10.5 * size, slope + random() * 4 - 2));
    }
  }
  context.fillStyle = colour("spark");
  context.fill(marks);
  const count = Math.ceil(width / apart - 0.01) + 1;
  drawChain(context, {
    count,
    apart,
    x: (width - (count - 1) * apart) / 2,
    y: floor,
    wave: rolling(turns, 0.2),
    colours: [colour("paper")],
  });
  return undefined;
};

/** Everybody a link may bring, hand in hand in all the inks. */
export const together: Drawing = ({ context, width, height, seconds, colour }) => {
  const apart = 130;
  const count = Math.ceil(width / apart - 0.01) + 1;
  drawChain(context, {
    count,
    apart,
    x: (width - (count - 1) * apart) / 2,
    y: height - 150,
    wave: rolling(seconds / 3, 0.2),
    colours: ["hello", "leaf", "plum", "spark"].map(colour),
  });
  return undefined;
};

/** A swell that comes, goes, and waits a little. */
const beat = (at: number) => {
  const t = at - Math.floor(at);
  return t < 0.56 ? (1 - Math.cos((t / 0.56) * turn)) / 2 : 0;
};

/** A ringing call: marks in rings around the picture, swelling one ring after the other. `middle` is its place from the top. */
export const ringing =
  (middle: () => number | null): Drawing =>
  ({ context, width, height, seconds, colour }) => {
    const y = middle();
    if (y === null) return undefined;
    const random = seeded(5);
    const marks = new Path2D();
    let radius = 112;
    for (let k = 0; k < 11; k++) {
      const size = 1 - k / 11;
      const count = 36 + k * 4;
      const [length, thick] = [5 + 20 * size, 1.5 + 7.2 * size];
      const swell = beat(seconds - (radius - 112) / 250);
      for (let i = 0; i < count; i++) {
        const angle = ((i + (k % 2) / 2) / count) * turn;
        const [atX, atY] = [width / 2 + radius * Math.cos(angle), y + radius * Math.sin(angle)];
        const [longer, tilt] = [random(), random()];
        if (atX < -9 || atX > width + 9 || atY > height + 9) continue;
        trace(marks, mark(atX, atY, (length + longer * 2 * size) * (0.8 + 0.52 * swell), thick * size * (0.74 + 0.82 * swell), angle * 57.3 + 90 + tilt * 4));
      }
      radius += length * 0.5 + 11 + (5 + 20 * (1 - (k + 1) / 11)) * 0.5;
    }
    context.fillStyle = colour("spark");
    context.fill(marks);
    return undefined;
  };

/** On the phone: the wave rolls through everyone's joined arms, lower when `quiet`. */
export const talking =
  (quiet: boolean): Drawing =>
  ({ context, width, height, seconds, colour }) => {
    const apart = 130;
    // An even number: a joined pair stands in the middle.
    const count = 2 * Math.ceil(width / apart / 2) + 2;
    const loud = 0.12 + 0.09 * (0.5 + 0.5 * Math.sin(seconds * 1.9)) * (0.6 + 0.4 * Math.sin(seconds * 0.73 + 1));
    drawChain(context, {
      count,
      apart,
      x: (width - (count - 1) * apart) / 2,
      y: height / 2,
      wave: rolling(seconds / 2.4, quiet ? 0.1 : loud),
      colours: [colour("paper")],
    });
    return undefined;
  };

/**
 * One answer of a poll: a mark for everyone who may still come, and each grows into a person when they do. `grown` keeps
 * how far each one is between frames, for as long as the answer is on screen.
 */
export const voting =
  (count: number, places: number, role: string, grown: number[]): Drawing =>
  ({ context, width, colour, still }) => {
    const apart = Math.min(24, Math.floor((width - 24) / Math.max(places, 4)));
    const step = 0.034;
    let settled = true;
    const path = new Path2D();
    for (let i = 0; i < places; i++) {
      const to = i < count ? 1 : 0;
      // The first drawing shows how it stands; only a vote that comes later grows.
      let now = grown[i] ?? to;
      if (still) now = to;
      else if (now < to && (i === 0 || (grown[i - 1] ?? 1) > 0.45)) now = Math.min(1, now + step / 0.42);
      else if (now > to) now = Math.max(0, now - step / 0.25);
      grown[i] = now;
      if (now !== to) settled = false;
      for (const outline of growing(i, 18 + i * apart, 19, apart, now)) trace(path, outline);
    }
    context.fillStyle = colour(role);
    context.fill(path);
    return settled;
  };

/** Thirty frames a second are enough for paper. */
const frameMs = 30;

export function LiveArt({ draw, className }: { draw: Drawing; className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    // Without a canvas (jsdom) there is nothing to see.
    const context = element?.getContext?.("2d");
    if (!element || !context) return;
    const lessMotion = matchMedia("(prefers-reduced-motion: reduce)");
    const style = getComputedStyle(element);
    const started = performance.now();
    let [last, request, resting] = [0, 0, false];

    const paint = (now: number) => {
      const [width, height] = [element.clientWidth, element.clientHeight];
      if (!width || !height) return;
      const scale = Math.min(3, devicePixelRatio || 1);
      const [across, down] = [Math.round(width * scale), Math.round(height * scale)];
      if (element.width !== across || element.height !== down) [element.width, element.height] = [across, down];
      context.setTransform(scale, 0, 0, scale, 0, 0);
      context.clearRect(0, 0, width, height);
      const still = lessMotion.matches;
      const done = draw({
        context,
        width,
        height,
        seconds: still ? 0.75 : (now - started) / 1000,
        colour: (role) => style.getPropertyValue(`--color-${role}`).trim(),
        still,
      });
      resting = done === true || still;
    };
    const tick = (now: number) => {
      request = 0;
      if (document.hidden) return;
      if (now - last >= frameMs) {
        last = now;
        paint(now);
      }
      if (!resting) request = requestAnimationFrame(tick);
    };
    const wake = () => {
      resting = false;
      if (!request) request = requestAnimationFrame(tick);
    };
    const sized = new ResizeObserver(() => {
      paint(performance.now());
      wake();
    });
    sized.observe(element);
    document.addEventListener("visibilitychange", wake);
    lessMotion.addEventListener("change", wake);
    const themed = new MutationObserver(wake);
    themed.observe(document.documentElement, { attributes: true });
    // The radio's night falls on the shell, or on one chat, and a drawing at rest has to take its colours too.
    const shell = element.closest(".shell");
    if (shell) themed.observe(shell, { subtree: true, attributeFilter: ["data-radio", "data-tone"] });
    paint(started);
    wake();
    return () => {
      cancelAnimationFrame(request);
      sized.disconnect();
      themed.disconnect();
      document.removeEventListener("visibilitychange", wake);
      lessMotion.removeEventListener("change", wake);
    };
  }, [draw]);
  return <canvas ref={canvas} className={className} aria-hidden="true" />;
}
