// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. What everything that moves on a chat's page shares.

/** The person asked for less motion, nobody is looking, or the web view cannot: everything is where it ends at once. */
export const calm = () =>
  typeof matchMedia !== "function" ||
  typeof Element.prototype.animate !== "function" ||
  document.hidden ||
  matchMedia("(prefers-reduced-motion: reduce)").matches;

export const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
export const mix = (from: number, to: number, at: number) => from + (to - from) * at;
export const eased = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2);

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Where something is in a box, as it lies: a polaroid's lean does not make it larger. */
export function boxIn(element: HTMLElement, frame: Element): Box {
  const a = element.getBoundingClientRect();
  const b = frame.getBoundingClientRect();
  const [w, h] = [element.offsetWidth, element.offsetHeight];
  return { x: a.left + a.width / 2 - b.left - w / 2, y: a.top + a.height / 2 - b.top - h / 2, w, h };
}

/** Draws on every frame until `step` says it is done. */
export function run(step: (ms: number) => boolean): void {
  let start: number | null = null;
  const go = (now: number) => {
    start ??= now;
    if (!step(now - start)) requestAnimationFrame(go);
  };
  if (!step(0)) requestAnimationFrame(go);
}
