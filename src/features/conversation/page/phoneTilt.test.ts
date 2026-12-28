// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { onPhoneTilt } from "./phoneTilt";

const held = (beta: number, gamma: number, alpha = 0) =>
  window.dispatchEvent(Object.assign(new Event("deviceorientation"), { alpha, beta, gamma }));
let now = 1000;
let stop = () => {};
let heard: [number, number][] = [];

beforeEach(() => {
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  Element.prototype.animate ??= (() => {}) as never;
  heard = [];
  stop = onPhoneTilt((x, y) => heard.push([x, y]));
});
afterEach(() => {
  stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const turn = (...pose: Parameters<typeof held>) => {
  now += 16;
  held(...pose);
  return heard.at(-1) ?? [0, 0];
};

it("tells which way it is turned, from however it is held", () => {
  for (const beta of [5, 50, 89, 120]) {
    now += 5000;
    turn(beta, 0);
    const [x] = turn(beta + 12, 0);
    expect(x, `held at ${beta}`).toBeGreaterThan(0.5);
  }
  now += 5000;
  turn(40, 0);
  const [x, y] = turn(40, 12);
  expect(y).toBeGreaterThan(0.5);
  expect(Math.abs(x)).toBeLessThan(0.05);
});

it("never goes past all the way, and comes straight back from there", () => {
  turn(40, 0);
  expect(turn(40, 70)[1]).toBeCloseTo(1, 1);
  expect(turn(40, 60)[1]).toBeLessThan(0.6);
});

it("held still it goes back to flat", () => {
  turn(40, 0);
  turn(40, 12);
  for (let i = 0; i < 1200; i++) turn(40, 12);
  expect(heard.at(-1)).toEqual([0, 0]);
});

it("does not listen to the phone when nobody listens to it", () => {
  stop();
  heard = [];
  turn(40, 0);
  turn(40, 12);
  expect(heard).toEqual([]);
});
