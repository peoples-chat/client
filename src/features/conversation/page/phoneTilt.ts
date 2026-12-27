// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. What turns under a mouse turns with the phone.
import { calm, clamp } from "./motion";

type Quaternion = readonly [w: number, x: number, y: number, z: number];
type Listener = (x: number, y: number) => void;

/** So far from how it is held, in degrees, a thing is turned all the way. */
const furthest = 17;
/** A hand is never quite still. */
const steady = 0.5;
/** How long it takes to get used to being held differently, in seconds. */
const settling = 3.2;

const listeners = new Set<Listener>();
let rest: Quaternion | null = null;
let heardAt = 0;
let sent: readonly [number, number] = [0, 0];

const times = (a: Quaternion, b: Quaternion): Quaternion => [
  a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
  a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
  a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
  a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
];
const half = Math.PI / 360;
/** The browser's three angles as one turn, as they jump when a phone is held upright. */
function poseOf(alpha: number, beta: number, gamma: number): Quaternion {
  const about = (degrees: number, axis: 1 | 2 | 3): Quaternion => {
    const [cos, sin] = [Math.cos(degrees * half), Math.sin(degrees * half)];
    return [cos, axis === 1 ? sin : 0, axis === 2 ? sin : 0, axis === 3 ? sin : 0];
  };
  return times(times(about(alpha, 3), about(beta, 1)), about(gamma, 2));
}
function nearer(from: Quaternion, to: Quaternion, by: number): Quaternion {
  const side = from.reduce((sum, value, i) => sum + value * (to[i] ?? 0), 0) < 0 ? -1 : 1;
  const mixed = from.map((value, i) => value + ((to[i] ?? 0) * side - value) * by);
  const length = Math.hypot(...mixed);
  return mixed.map((value) => value / length) as unknown as Quaternion;
}
/** From one pose to another in degrees: about the axis across the phone, and about the one along it. */
function between(from: Quaternion, to: Quaternion): [number, number] {
  const turn = times([from[0], -from[1], -from[2], -from[3]], to);
  const scale = (turn[0] < 0 ? -1 : 1) / half;
  return [turn[1] * scale, turn[2] * scale];
}
const share = (degrees: number) => Math.sign(degrees) * clamp((Math.abs(degrees) - steady) / (furthest - steady), 0, 1);

function heard({ alpha, beta, gamma }: DeviceOrientationEvent) {
  if (beta === null || gamma === null || calm()) return;
  const pose = poseOf(alpha ?? 0, beta, gamma);
  const now = performance.now();
  const passed = Math.min(0.2, (now - heardAt) / 1000);
  if (rest === null || now - heardAt > 1500) rest = pose;
  heardAt = now;
  const far = Math.hypot(...between(rest, pose));
  rest = nearer(rest, pose, far > furthest ? 1 - furthest / far : 1 - Math.exp(-passed / settling));
  const [across, along] = between(rest, pose);
  const angle = (screen.orientation?.angle ?? 0) * 2 * half;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const [x, y] = [share(across * cos - along * sin), share(across * sin + along * cos)];
  const flat = x === 0 && y === 0;
  if (Math.abs(x - sent[0]) + Math.abs(y - sent[1]) < 0.012 && !(flat && (sent[0] !== 0 || sent[1] !== 0))) return;
  sent = [x, y];
  for (const listener of [...listeners]) listener(x, y);
}

/**
 * Tells how far the phone is turned from how it is held, whichever way that is: about the axis across the screen and about the
 * one up it, from -1 to 1. Held still it goes back to 0 in a few seconds. A computer says nothing, and neither does an
 * iPhone until `askForPhoneTilt`. The sensor is only on while somebody listens.
 */
export function onPhoneTilt(listener: Listener): () => void {
  if (listeners.size === 0 && typeof window !== "undefined") window.addEventListener("deviceorientation", heard);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.removeEventListener("deviceorientation", heard);
    rest = null;
    sent = [0, 0];
    heardAt = 0;
  };
}

let asked = false;
/** Call it from a tap on something that turns: an iPhone only lets itself be asked then. It asks once. */
export function askForPhoneTilt(): void {
  const event = globalThis.DeviceOrientationEvent as { requestPermission?: () => Promise<string> } | undefined;
  if (asked || heardAt !== 0 || typeof event?.requestPermission !== "function") return;
  asked = true;
  event.requestPermission().then(
    () => {
      if (listeners.size === 0) return;
      window.removeEventListener("deviceorientation", heard);
      window.addEventListener("deviceorientation", heard);
    },
    () => {},
  );
}
