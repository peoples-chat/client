// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// The contrast formula is translated from White Noise: whitenoise-ios/Components/WCAGContrast.swift
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("src/styles/tokens.css", "utf8");

function block(selector: string): Record<string, string> {
  const start = css.indexOf("{", css.indexOf(`${selector} {`));
  const body = css.slice(start + 1, css.indexOf("}", start));
  return Object.fromEntries([...body.matchAll(/--(color-[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]]));
}

const light = block(":root");
const system = block(':root:not([data-theme="light"])');
const chosen = block(':root[data-theme="dark"]');
const themes = { light, dark: { ...light, ...system } };

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const component = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return component <= 0.04045 ? component / 12.92 : ((component + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(first: string, second: string): number {
  const [a, b] = [luminance(first), luminance(second)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const onEverySurface = ["text", "text-muted", "link", "danger-text", "radio-text"].flatMap((text) =>
  ["bg", "surface-raised", "surface-muted"].map((surface) => [text, surface] as const),
);
const pairs = [
  ...onEverySurface,
  ["text", "primary-soft"],
  ["text-muted", "primary-soft"],
  ["on-primary-soft", "primary-soft"],
  ["text", "bubble-in"],
  ["text-muted", "bubble-in"],
  ["on-primary", "primary"],
  ["on-primary", "primary-quote"],
  ["on-primary-muted", "primary"],
  ["on-primary", "danger"],
  ["on-radio", "radio"],
  ["radio-text", "radio-soft"],
  ["text", "radio-soft"],
  ["sender-blue", "bubble-in"],
  ["sender-plum", "bubble-in"],
  ["call-text", "call-bg"],
  ["call-text-muted", "call-bg"],
] as const;

describe("tokens", () => {
  it("has the same dark values for the system's dark and the chosen one", () => {
    expect(Object.keys(system).length).toBeGreaterThan(20);
    expect(chosen).toEqual(system);
    expect(Object.keys(light)).toEqual(expect.arrayContaining(Object.keys(system)));
  });

  for (const [name, theme] of Object.entries(themes)) {
    it.each(pairs)(`${name}: %s reads on %s`, (text, surface) => {
      expect(contrast(theme[`color-${text}`] ?? "", theme[`color-${surface}`] ?? "")).toBeGreaterThanOrEqual(4.5);
    });
  }

  it("defines every token the style sheets use", () => {
    const defined = new Set([...css.matchAll(/(--[\w-]+):/g)].map((m) => m[1]));
    const sheets = ["src/styles/base.css", ...readdirSync("src/ui").filter((f) => f.endsWith(".css")).map((f) => `src/ui/${f}`)];
    for (const sheet of sheets) {
      const used = [...readFileSync(sheet, "utf8").matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]);
      expect(used.filter((token) => token !== "--tint" && !defined.has(token))).toEqual([]);
    }
  });

  it("has no colours of its own in the components", () => {
    expect(readFileSync("src/ui/ui.css", "utf8")).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });
});
