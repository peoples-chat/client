// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. Under a mouse a thing turns towards it, as the polaroids do, and a phone turns all that hang in sight.
// From close by one can also take hold of it and turn it further.
import { calm, clamp } from "../conversation/page/motion";
import { onPhoneTilt } from "../conversation/page/phoneTilt";
import { canTurn } from "./renderer";

interface Turn {
  show: (x: number, y: number) => void;
  /** How far a mouse or a phone turns it, in degrees. */
  most: number;
  x: number;
  y: number;
  goalX: number;
  goalY: number;
  /** A finger or the mouse has hold of it. */
  held: boolean;
  /** A mouse is over it. */
  under: boolean;
}

const turns = new Map<HTMLElement, Turn>();
/** What is held up to the eye: while there is one, nothing else turns. */
let near: HTMLElement | null = null;
let awake = false;
let last = 0;

function wake() {
  if (awake) return;
  awake = true;
  last = performance.now();
  requestAnimationFrame(step);
}

function step(now: number) {
  const passed = clamp((now - last) / 1000, 0, 0.05);
  last = now;
  let more = false;
  for (const turn of turns.values()) {
    if (turn.x === turn.goalX && turn.y === turn.goalY) continue;
    const by = 1 - Math.exp(-passed / (turn.held ? 0.05 : 0.13));
    turn.x += (turn.goalX - turn.x) * by;
    turn.y += (turn.goalY - turn.y) * by;
    if (Math.abs(turn.goalX - turn.x) + Math.abs(turn.goalY - turn.y) < 0.03) [turn.x, turn.y] = [turn.goalX, turn.goalY];
    else more = true;
    turn.show(turn.x, turn.y);
  }
  if (more) requestAnimationFrame(step);
  else awake = false;
}

function aim(turn: Turn, x: number, y: number) {
  if (calm() || !canTurn()) return;
  [turn.goalX, turn.goalY] = [x, y];
  wake();
}

const inSight = (element: HTMLElement) => {
  const { top, bottom, width } = element.getBoundingClientRect();
  return width > 0 && bottom > 0 && top < window.innerHeight;
};

function tilted(x: number, y: number) {
  for (const [element, turn] of turns) {
    if (turn.held || turn.under) continue;
    if ((near === null || near === element) && inSight(element)) aim(turn, x * turn.most, y * turn.most);
    else aim(turn, 0, 0);
  }
}

const furthest = 38;
const pulled = (degrees: number) => furthest * Math.tanh(degrees / furthest);

/** `show` draws it turned, in degrees, until the returned function is called. `close`: held up to the eye, over the others. */
export function turnable(element: HTMLElement, show: Turn["show"], close = false): { stop: () => void; at: () => [number, number] } {
  const turn: Turn = { show, most: close ? 17 : 13, x: 0, y: 0, goalX: 0, goalY: 0, held: false, under: false };
  if (turns.size === 0) stopTilt = onPhoneTilt(tilted);
  turns.set(element, turn);
  if (close) {
    near = element;
    tilted(0, 0);
  }
  const listening = new AbortController();
  const { signal } = listening;
  let hold: { id: number; x: number; y: number; fromX: number; fromY: number } | null = null;
  // Close by, the mouse need not be on it.
  const surface = close ? window : element;
  surface.addEventListener(
    "pointermove",
    (event) => {
      const { clientX, clientY, pointerType } = event as PointerEvent;
      if (hold) return aim(turn, pulled(hold.fromX + (clientY - hold.y) * 0.28), pulled(hold.fromY + (clientX - hold.x) * 0.28));
      if (pointerType === "touch") return;
      const box = element.getBoundingClientRect();
      const [x, y] = [((clientX - box.left) / box.width) * 2 - 1, ((clientY - box.top) / box.height) * 2 - 1];
      turn.under = Math.abs(x) < 1.25 && Math.abs(y) < 1.25;
      aim(turn, turn.under ? clamp(y, -1, 1) * turn.most : 0, turn.under ? clamp(x, -1, 1) * turn.most : 0);
    },
    { signal },
  );
  const letGo = () => {
    hold = null;
    turn.held = turn.under = false;
    aim(turn, 0, 0);
  };
  element.addEventListener("pointerleave", () => !hold && letGo(), { signal });
  if (close) {
    element.addEventListener(
      "pointerdown",
      (event) => {
        if (event.button !== 0) return;
        hold = { id: event.pointerId, x: event.clientX, y: event.clientY, fromX: turn.x, fromY: turn.y };
        turn.held = true;
        element.setPointerCapture(event.pointerId);
      },
      { signal },
    );
    for (const end of ["pointerup", "pointercancel"]) element.addEventListener(end, letGo, { signal });
  }
  return {
    at: () => [turn.x, turn.y],
    stop: () => {
      listening.abort();
      turns.delete(element);
      if (near === element) near = null;
      if (turns.size === 0) stopTilt();
    },
  };
}
let stopTilt = () => {};
