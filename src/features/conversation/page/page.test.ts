// SPDX-License-Identifier: AGPL-3.0-only
// What moves on a chat's page, without a screen. How it looks is in tests/browser/living-chat.spec.ts.
import { describe, expect, it } from "vitest";
import type { TimelineMessageRecord } from "../../../backend/backend";
import { curve, glide } from "../../media/polaroid/closer";
import { layOf, poseOf } from "../../media/polaroid/pile";
import { cardText } from "../messages/Message";
import { glidePath } from "./arrivals";
import { distanceTo, patterns } from "./ground";
import { lightOf, stampTimes, swing } from "./stamp";
import { cutAt } from "./sticker";

describe("the glide", () => {
  it("starts where the eye saw it, never goes past the end, and ends there", () => {
    const path = glidePath(120).map(([at]) => at);
    expect(path[0]).toBe(120);
    expect(path.at(-1)).toBe(0);
    expect(path.every((at, index) => index === 0 || at <= (path[index - 1] ?? 0) + 0.01)).toBe(true);
    // Under half a second: nobody waits for it.
    expect((path.length * 1000) / 120).toBeLessThan(500);
  });

  it("goes on with the speed it had when another message comes", () => {
    const [, second] = glidePath(80);
    const [, faster] = glidePath(80, 0, -900);
    expect(faster?.[0]).toBeLessThan(second?.[0] ?? 0);
  });
});

describe("the pattern of the page", () => {
  it("is the same every time a part of it is drawn", () => {
    for (const pattern of Object.values(patterns)) {
      const [first, again] = [0, 1].map(() => {
        const marks: { x: number; y: number; turn: number }[] = [];
        pattern.row(-4, 390, marks);
        return marks;
      });
      expect(first?.length).toBeGreaterThan(5);
      expect(first).toEqual(again);
    }
  });

  it("knows how far a mark is from a message's outline", () => {
    const box = { x: 10, y: 10, w: 100, h: 40 };
    expect(distanceTo(160, 30, box)).toBeCloseTo(50);
    expect(distanceTo(60, 30, box)).toBeLessThan(0);
  });
});

describe("the stamp", () => {
  it("lies flat on the page when it prints, and is off to the side before and after", () => {
    const { come, rest, go } = stampTimes;
    expect(swing(come + rest / 2, 200, 60)).toEqual({ x: 0, z: 0, roll: 0, pitch: 0, yaw: 0 });
    expect(swing(0, 200, 60).x).toBe(1);
    expect(swing(come + rest + go, 200, 60).x).toBeGreaterThan(1);
  });

  it("has the ink of the message", () => {
    const [r, g, b] = lightOf("rgb(255, 0, 128)");
    expect([r, g]).toEqual([1, 0]);
    expect(b).toBeCloseTo(0.22, 2);
  });
});

it("the sticker is cut along a straight line", () => {
  const paper = [[0, 0], [10, 0], [10, 10], [0, 10]] as const;
  expect(cutAt([...paper], [1, 0], 4, 1)).toEqual([[0, 0], [4, 0], [4, 10], [0, 10]]);
  expect(cutAt([...paper], [1, 0], 4, -1)).toEqual([[4, 0], [10, 0], [10, 10], [4, 10]]);
});

describe("a polaroid", () => {
  it("lies crooked in its own way, always the same, and straight from close by", () => {
    expect(layOf("abc", 1, 3)).toEqual(layOf("abc", 1, 3));
    expect(layOf("abc", 0, 1)).toMatchObject({ x: 0, y: 0 });
    expect(Math.abs(layOf("abc", 2, 3).turn)).toBeLessThan(4);
    expect(poseOf(layOf("abc", 2, 3), 1)).toMatch(/^translate\(-?0\.00px,-?0\.00px\) rotate\(-?0\.000deg\)$/);
  });

  it("goes from the chat into the air in one movement", () => {
    expect([curve(0), curve(1)].map((value) => Math.round(value * 1000))).toEqual([0, 1000]);
    expect(glide(5, 80, 0, 1, 200, 0)).toBe(5);
    expect(glide(5, 80, 0, 1, 200, 1)).toBe(80);
  });

  it("has a short line on its card, and nothing that has a look of its own", () => {
    const text = (plaintext: string) => cardText({ plaintext, sticker: null } as TimelineMessageRecord);
    expect(text("From the lake")).toBe("From the lake");
    for (const other of ["", "a\nb", "see https://example.org", "*bold*", "@Ana look", "x".repeat(81)]) expect(text(other)).toBeNull();
  });
});
