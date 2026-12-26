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

const onEverySurface = ["text", "text-muted", "link", "danger-text", "radio-text", "notice-text"].flatMap((text) =>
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
  ["notice-text", "notice-soft"],
  ["text", "notice-soft"],
  ["text-muted", "notice-soft"],
  ["danger-text", "notice-soft"],
  ["on-notice", "notice"],
  ["sender-blue", "blue-soft"],
  ["sender-blue", "bubble-in"],
  ["sender-plum", "bubble-in"],
  ["sender-brick", "bubble-in"],
  ["sender-teal", "bubble-in"],
  ["sender-indigo", "bubble-in"],
  ["sender-rose", "bubble-in"],
  ["sender-olive", "bubble-in"],
  ["call-text", "call-bg"],
  ["call-text-muted", "call-bg"],
  ["here", "bg"],
  ["here", "surface-raised"],
  ["on-hello", "hello"],
  ["on-leaf", "leaf"],
  ["on-leaf-muted", "leaf"],
  ["on-leaf", "leaf-quote"],
  ["on-night", "night"],
  ["on-night", "night-slip"],
  ["radio", "night"],
  ["radio", "night-slip"],
  ["on-paper", "paper"],
  ["chat-plum", "paper"],
  ["text", "field"],
  ["text-muted", "field"],
] as const;

const searchSheet = readFileSync("src/features/search/search.css", "utf8");

/** The colour tokens a rule of the search's style sheet sets, by property. */
function searchRule(selector: string): Record<string, string> {
  const at = searchSheet.indexOf(`\n${selector} {`);
  if (at < 0) throw new Error(`search.css has no rule ${selector}`);
  const start = searchSheet.indexOf("{", at);
  const body = searchSheet.slice(start + 1, searchSheet.indexOf("}", start));
  return Object.fromEntries([...body.matchAll(/([\w-]+):\s*var\(--color-([\w-]+)\)/g)].map((m) => [m[1], m[2]]));
}

/** The search's colours on what they are drawn on (#927): what a rule sets itself, or the surfaces under it. */
function searchPairs(): [string, string, string][] {
  const highlight = searchRule("::highlight(search-match)");
  const icon = searchRule(".shared-media-row-icon");
  const mark = searchRule(".search-mark");
  const idn = searchRule(".shared-media-idn");
  // A result row is on the page or the raised pane, and on surface-muted while hovered or chosen.
  const rows = ["bg", "surface-raised", "surface-muted"];
  return [
    ["the match in a bubble", highlight.color ?? "", highlight["background-color"] ?? ""],
    ["a shared item's icon", icon.color ?? "", icon.background ?? ""],
    ...rows.map((surface): [string, string, string] => ["a matched word", mark.color ?? "", surface]),
    ...rows.map((surface): [string, string, string] => ["a risky link's glyph", idn.color ?? "", surface]),
  ];
}

describe("the search's colours", () => {
  it("are role tokens, not an appearance swatch", () => {
    expect(searchSheet).not.toMatch(/--color-chat-/);
  });

  for (const [name, theme] of Object.entries(themes)) {
    it.each(searchPairs())(`${name}: %s (%s on %s) reads`, (_, text, surface) => {
      expect(theme[`color-${text}`], text).toBeDefined();
      expect(theme[`color-${surface}`], surface).toBeDefined();
      expect(contrast(theme[`color-${text}`] ?? "", theme[`color-${surface}`] ?? "")).toBeGreaterThanOrEqual(4.5);
    });
  }
});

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

  // #1053: each chat colour's set reads, in both themes: Moss is the theme's primary, the others the same in both.
  const ownPairs = [
    ["on-own", "own"],
    ["on-own", "own-quote"],
    ["on-own-muted", "own"],
  ] as const;
  const resolved = (theme: Record<string, string>, value: string): string => {
    const reference = value.match(/^var\(--(color-[\w-]+)\)$/)?.[1];
    return reference ? resolved(theme, theme[reference] ?? "") : value;
  };
  for (const colour of ["moss", "petrol", "plum", "honey", "graphite"]) {
    const set = colour === "moss" ? {} : block(`:root[data-chat-colour="${colour}"]`);
    if (colour !== "moss") {
      it(`has every own-bubble token for ${colour}`, () => {
        expect(Object.keys(set).sort()).toEqual(["color-on-own", "color-on-own-muted", "color-own", "color-own-quote"]);
      });
    }
    for (const [name, theme] of Object.entries(themes)) {
      it.each(ownPairs)(`${name}, ${colour}: %s reads on %s`, (text, surface) => {
        const chosen = { ...theme, ...set };
        const [first, second] = [resolved(chosen, chosen[`color-${text}`] ?? ""), resolved(chosen, chosen[`color-${surface}`] ?? "")];
        expect(first).toMatch(/^#[0-9a-f]{6}$/);
        expect(second).toMatch(/^#[0-9a-f]{6}$/);
        expect(contrast(first, second)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  it("the swatch of each chat colour is its own bubble", () => {
    for (const colour of ["petrol", "plum", "honey", "graphite"]) {
      expect(block(`:root[data-chat-colour="${colour}"]`)["color-own"]).toBe(light[`color-chat-${colour}`]);
    }
  });

  it("defines every token the style sheets use", () => {
    // The print's own are beside its rules, and an avatar's ink beside its tones.
    const own = ["src/styles/print.css", "src/ui/ui.css"].map((sheet) => readFileSync(sheet, "utf8")).join();
    const defined = new Set([...(css + own).matchAll(/(--[\w-]+):/g)].map((m) => m[1]));
    const sheets = ["src/styles/base.css", "src/features/search/search.css", ...readdirSync("src/ui").filter((f) => f.endsWith(".css")).map((f) => `src/ui/${f}`)];
    for (const sheet of sheets) {
      const used = [...readFileSync(sheet, "utf8").matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]);
      expect(used.filter((token) => token !== "--tint" && !defined.has(token))).toEqual([]);
    }
  });

  // UI spec U15: honey is seen only where a message goes by radio. Notices have a neutral colour of their own.
  it("has a neutral notice colour, light and dark, that is not honey", () => {
    for (const theme of Object.values(themes)) {
      for (const token of ["notice", "notice-soft", "notice-text"]) {
        expect(theme[`color-${token}`], token).toMatch(/^#[0-9a-f]{6}$/);
        const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(theme[`color-${token}`]?.slice(at, at + 2) ?? "", 16));
        // Neutral: no channel far from the others, unlike honey's red-and-green over blue.
        expect(Math.max(r ?? 0, g ?? 0, b ?? 0) - Math.min(r ?? 0, g ?? 0, b ?? 0), token).toBeLessThan(24);
      }
    }
    expect(system["color-notice-soft"]).not.toBe(light["color-notice-soft"]);
  });

  it("uses the radio's colours only in radio components", () => {
    const sheets = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() ? sheets(`${dir}/${entry.name}`) : /\.(css|tsx?)$/.test(entry.name) ? [`${dir}/${entry.name}`] : [],
      );
    const radioToken = /--color-(on-)?radio\b/;
    const misuses: string[] = [];
    let checked = 0;
    for (const sheet of sheets("src")) {
      if (sheet === "src/styles/tokens.css" || sheet.endsWith(".test.ts") || sheet.endsWith(".test.tsx")) continue;
      const text = readFileSync(sheet, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      if (!sheet.endsWith(".css")) {
        // Code draws with classes; a radio token in an inline style is in a radio file or not at all.
        if (radioToken.test(text) && !sheet.includes("/radio/")) misuses.push(sheet);
        continue;
      }
      for (const [, selector = "", body = ""] of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!radioToken.test(body)) continue;
        checked += 1;
        if (!sheet.startsWith("src/features/radio/") && !/radio/.test(selector)) misuses.push(`${sheet}: ${selector.trim()}`);
      }
    }
    expect(checked).toBeGreaterThan(10);
    expect(misuses).toEqual([]);
  });

  it("has no colours of its own in the components", () => {
    expect(readFileSync("src/ui/ui.css", "utf8")).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });
});

/** Degrees, 0 to 360. */
function hue(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const range = max - Math.min(r, g, b);
  if (range === 0) return 0;
  const sector = max === r ? (g - b) / range : max === g ? (b - r) / range + 2 : (r - g) / range + 4;
  return (sector * 60 + 360) % 360;
}

// U26: eight names' colours in a group, each readable on a received bubble (above), none of them honey (U15).
describe("the names' colours", () => {
  const tones = ["plum", "blue", "brick", "teal", "indigo", "rose", "olive"];
  for (const [name, theme] of Object.entries(themes)) {
    it.each(tones)(`${name}: %s is not honey`, (tone) => {
      const distance = Math.abs(hue(theme[`color-sender-${tone}`] ?? "") - hue(theme["color-radio"] ?? ""));
      expect(Math.min(distance, 360 - distance)).toBeGreaterThan(25);
    });
  }
});
