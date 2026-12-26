// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: holds the style sheets to docs/brand.md, so that a new screen looks as if the same hand cut it.
import { globSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sheets = globSync("src/{app,features,shell,ui}/**/*.css").map((path) => path.replaceAll("\\", "/")).sort();
/** A style sheet without its comments, which speak of #issues, and its pictures. */
const read = (path: string) => readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/url\((?:'[^']*'|"[^"]*"|[^)]*)\)/g, "");

/** How often `rule` is broken in each style sheet that breaks it. */
function broken(rule: RegExp, but: (path: string) => boolean = () => false): Record<string, number> {
  const found = sheets.filter((path) => !but(path)).map((path) => [path, read(path).match(rule)?.length ?? 0] as const);
  return Object.fromEntries(found.filter(([, count]) => count > 0));
}

/**
 * What was there when the rules came, most of it over photos and video, where no paper is. A number only gets smaller. Do not
 * add to it: docs/brand.md says what to do instead.
 */
const leftovers: Record<"colours" | "seeThrough" | "yellow" | "sizes", Record<string, number>> = {
  colours: {
    "src/features/calls/calls.css": 2,
    "src/features/conversation/actions/actions.css": 1,
    "src/features/conversation/attach/attach.css": 7,
    "src/features/lock/lock.css": 4,
    "src/features/media/media.css": 12,
    "src/features/onboarding/onboarding.css": 2,
    "src/features/polls/polls.css": 7,
    "src/features/radio/radio.css": 6,
    "src/features/search/search.css": 2,
    "src/features/voice/voice.css": 1,
  },
  seeThrough: {
    "src/features/chats/details/chatDetails.css": 1,
    "src/features/conversation/actions/actions.css": 2,
    "src/features/conversation/attach/attach.css": 2,
    "src/features/conversation/messages/messages.css": 3,
    "src/features/conversation/threads/threads.css": 1,
    "src/features/devices/codeLink.css": 1,
    "src/features/media/media.css": 1,
    "src/features/onboarding/onboarding.css": 1,
    "src/features/settings/account/account.css": 1,
    "src/features/settings/system/system.css": 2,
    "src/ui/ui.css": 1,
  },
  yellow: {
    "src/features/calls/calls.css": 3,
    "src/features/chats/backup.css": 1,
    "src/features/chats/chats.css": 1,
    "src/features/conversation/composer/composer.css": 2,
    "src/features/conversation/messages/messages.css": 4,
    "src/features/profile/profile.css": 1,
    "src/features/settings/account/account.css": 1,
    "src/ui/ui.css": 2,
  },
  sizes: {
    "src/features/chats/chats.css": 1,
    "src/features/conversation/composer/composer.css": 1,
    "src/features/conversation/messages/messages.css": 1,
    "src/features/devices/codeLink.css": 2,
    "src/features/devices/devices.css": 1,
    "src/features/emoji/emoji.css": 5,
    "src/features/radio/radio.css": 15,
    "src/features/settings/account/account.css": 2,
    "src/shell/Shell.css": 2,
  },
};

describe("the style sheets keep to docs/brand.md", () => {
  it("take their colours from src/styles/tokens.css, by role", () => {
    expect(broken(/#[0-9a-f]{3,8}\b|\b(?:rgb|hsl|oklch)a?\(/gi), "a colour of its own: use a token (docs/brand.md, Colour)").toEqual(leftovers.colours);
  });

  it("have nothing see-through: a mark is there or not", () => {
    expect(
      broken(/opacity:\s*0?\.\d+|color-mix\([^;]*transparent|backdrop-filter|(?:linear|radial|conic)-gradient\(/g),
      "see-through or a gradient: make it smaller instead (docs/brand.md, rule 1)",
    ).toEqual(leftovers.seeThrough);
  });

  it("keep yellow and black for the radio", () => {
    expect(
      broken(/var\(--color-(?:radio|night|stamp|chat-honey)\b/g, (path) => path.startsWith("src/features/radio/")),
      "yellow or black off the radio (docs/brand.md, rule 5)",
    ).toEqual(leftovers.yellow);
  });

  it("size text with the tokens, which follow the system's text size", () => {
    expect(broken(/font-size:\s*[\d.]+px/g), "text in px (docs/brand.md, Type)").toEqual(leftovers.sizes);
  });

  it("give every surface its cut edge in Firefox too", () => {
    const print = read("src/styles/print.css");
    const [faces = ""] = print.match(/:where\([^{]*?\)(?=::before)/) ?? [];
    const firefox = print.slice(print.indexOf("@supports not"));
    const names = [...new Set(faces.match(/\.[a-z][\w-]*/g))];
    expect(names.length).toBeGreaterThan(20);
    expect(names.filter((name) => !firefox.includes(name))).toEqual([]);
  });
});
