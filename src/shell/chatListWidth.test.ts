// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-macTests/ChatListWidthTests.swift
import { describe, expect, it } from "vitest";
import {
  chatListWidthKey,
  collapsedWidth,
  collapseThreshold,
  createChatListWidth,
  defaultWidth,
  drawnWidth,
  isCollapsed,
  maximumWidth,
  minimumExpandedWidth,
  resolveWidth,
  restoredWidth,
  steppedWidth,
} from "./chatListWidth";
import { layoutFor } from "./layout";

describe("a dragged width", () => {
  it("stays in the allowed range", () => {
    expect(resolveWidth(1000)).toBe(maximumWidth);
    expect(resolveWidth(260)).toBe(260);
    expect(resolveWidth(minimumExpandedWidth - 1)).toBe(minimumExpandedWidth);
  });

  it("snaps past the threshold instead of narrowing further", () => {
    expect([collapseThreshold - 1, 0, -400].map((width) => resolveWidth(width))).toEqual([84, 84, 84]);
    expect(resolveWidth(collapseThreshold)).toBe(minimumExpandedWidth);
  });

  it("never rests between the two forms", () => {
    for (let proposed = -200; proposed <= 600; proposed += 1) {
      const width = resolveWidth(proposed);
      expect(width === collapsedWidth || (width >= minimumExpandedWidth && width <= maximumWidth)).toBe(true);
    }
  });

  it("does not collapse a list with no avatar-only form", () => {
    expect(resolveWidth(40, false)).toBe(minimumExpandedWidth);
    expect(resolveWidth(280, false)).toBe(280);
  });

  it("is the default when it is no number", () => {
    expect([Number.NaN, Number.POSITIVE_INFINITY].map((width) => resolveWidth(width))).toEqual([300, 300]);
  });
});

it("restores a width, and the default when there is none", () => {
  expect([null, "", "270", "900", "12", "wide"].map(restoredWidth)).toEqual([300, 300, 270, 300, 84, 300]);
  expect(defaultWidth).toBe(maximumWidth);
});

it("is collapsed below the narrowest full row", () => {
  expect([84, 249.5, 250, 300].map(isCollapsed)).toEqual([true, true, false, false]);
});

describe("a step", () => {
  it("reaches both forms", () => {
    expect(steppedWidth(250, "narrower")).toBe(84);
    expect(steppedWidth(84, "wider")).toBe(250);
    expect(steppedWidth(84, "narrower")).toBe(84);
    expect(steppedWidth(300, "wider")).toBe(300);
    expect(steppedWidth(275, "narrower")).toBe(255);
    expect(steppedWidth(275, "wider")).toBe(295);
    expect(steppedWidth(255, "narrower")).toBe(250);
    expect(steppedWidth(250, "narrower", false)).toBe(250);
    expect(steppedWidth(Number.NaN, "wider")).toBe(300);
  });
});

it("keeps the choice, and draws a list without an avatar-only form wider", () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  };
  const choice = createChatListWidth(storage);
  choice.set(84);
  expect(kept.get(chatListWidthKey)).toBe("84");
  expect([drawnWidth(choice.width(), true), drawnWidth(choice.width(), false)]).toEqual([84, 250]);
  expect(createChatListWidth(storage).width()).toBe(84);
});

describe("the columns", () => {
  it("are one below 900 px and two from there", () => {
    expect([390, 899, 900, 1280].map((width) => layoutFor(width, 300).columns)).toEqual([1, 1, 2, 2]);
  });

  it("have the details beside them only where there is room", () => {
    expect([390, 900, 1167, 1168, 1280].map((width) => layoutFor(width, 300).detailsBeside)).toEqual([
      false, false, false, true, true,
    ]);
    expect([84, 0].map((list) => layoutFor(952, list).detailsBeside)).toEqual([true, true]);
  });
});
