// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios: MarkdownMessageBuilderTests and MarkdownTimestampTests.
import { describe, expect, it } from "vitest";
import type { MarkdownBlock, MarkdownInline } from "../../../backend/backend";
import { type Block, bodyText, buildMarkdown, type BuildContext, excerpt, maxDepth, type Run } from "./markdown";
import { displayLocale, nextRefresh, spokenTimestamp, staticTimestampText, timestampText } from "./timestamps";

const instant = 1_767_272_709; // 2026-01-01 13:05:09 UTC, a Thursday
const context: BuildContext = {
  now: (instant - 300) * 1000,
  locale: "en-US",
  timeZone: "UTC",
  mentionName: () => null,
  imageLabel: "Image",
};

const text = (content: string): MarkdownInline => ({ type: "text", content });
const para = (...inlines: MarkdownInline[]): MarkdownBlock => ({ type: "paragraph", inlines });
const build = (blocks: MarkdownBlock[], change: Partial<BuildContext> = {}, truncated = false) =>
  buildMarkdown({ blocks, truncated, blankLinesBefore: [] }, { ...context, ...change });
const runsOf = (...inlines: MarkdownInline[]): Run[] => {
  const [first] = build([para(...inlines)]).blocks ?? [];
  return first?.type === "paragraph" ? first.runs : [];
};
const said = (runs: Run[]) => runs.map((run) => run.text).join("");
const link = (dest: string, label = "label", classification: "web" | "dangerous" = "web"): MarkdownInline => ({
  type: "link",
  dest,
  title: null,
  children: [text(label)],
  classification,
});
const image = (dest: string, alt: MarkdownInline[]): MarkdownInline => ({
  type: "image",
  dest,
  title: null,
  alt,
  classification: "web",
});
const npub = "npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg";
const normal = (value: string) => value.replace(/[\u{202f}\u{a0}]/gu, " ");

describe("the looks of text", () => {
  it("add up", () => {
    const runs = runsOf(
      text("a"),
      { type: "strong", children: [text("b"), { type: "emph", children: [text("c")] }] },
      { type: "strikethrough", children: [text("d")] },
      { type: "code", content: "e" },
      { type: "math", content: "f" },
    );
    expect(runs).toEqual([
      { text: "a" },
      { text: "b", bold: true },
      { text: "c", bold: true, italic: true },
      { text: "d", strike: true },
      { text: "e", mono: true, shaded: true },
      { text: "f", mono: true, shaded: true },
    ]);
  });

  it("make a soft break a space, and hard ones at most a blank line", () => {
    expect(said(runsOf(text("a"), { type: "softBreak" }, text("b")))).toBe("a b");
    const breaks = Array.from({ length: 10 }, (): MarkdownInline => ({ type: "hardBreak" }));
    expect(said(runsOf(text("a"), ...breaks, text("b")))).toBe("a\n\nb");
    expect(said(runsOf({ type: "hardBreak" }, text("b")))).toBe("b");
  });

  it("have nothing in them that hides or turns text around", () => {
    expect(said(runsOf(text("user\u{202e}txt.exe\u{200b}")))).toBe("usertxt.exe");
    expect(build([{ type: "codeBlock", kind: "fenced", info: "", content: "safe()\u{202e}\u0007\n" }]).blocks).toEqual([
      { type: "code", text: "safe()", language: null },
    ]);
  });
});

describe("links", () => {
  it("are those that may be opened", () => {
    expect(runsOf(link("https://example.com/x"))).toEqual([{ text: "label", link: "https://example.com/x" }]);
    for (const dest of ["javascript:alert(1)", "data:text/html,<b>x</b>", "file:///etc/passwd", "ftp://host/x", "/a", ""]) {
      expect(runsOf(link(dest))).toEqual([{ text: "label" }]);
    }
    expect(runsOf(link("https://example.com", "label", "dangerous"))).toEqual([{ text: "label" }]);
  });

  it("are made of bare addresses", () => {
    expect(runsOf({ type: "autolink", url: "a@b.com", kind: "email", classification: "contact" })).toEqual([
      { text: "a@b.com", link: "mailto:a@b.com" },
    ]);
    expect(runsOf({ type: "autolink", url: "www.example.com/p", kind: "www", classification: "web" })).toEqual([
      { text: "www.example.com/p", link: "https://www.example.com/p" },
    ]);
  });

  it("stand in for images, which are never loaded", () => {
    const address = "https://example.com/pic.png";
    expect(runsOf(image(address, [text("a cat")]))).toEqual([{ text: "a cat", link: address, imageLink: true }]);
    expect(said(runsOf(image(address, [])))).toBe("Image");
    expect(said(runsOf(image(address, [{ type: "emph", children: [text("\u{202e}\u{200b}")] }])))).toBe("Image");
    expect(runsOf(image("file:///etc/passwd", [text("alt")]))).toEqual([{ text: "alt" }]);
    const outer = { ...link("https://outer.com/"), children: [image(address, [text("a")])] } as MarkdownInline;
    expect(runsOf(outer)[0]?.link).toBe("https://outer.com/");
  });
});

describe("mentions", () => {
  const mention: MarkdownInline = { type: "nostrMention", entity: { hrp: "npub", bech32: npub } };
  const uri: MarkdownInline = { type: "nostrUri", entity: { hrp: "npub", bech32: npub } };
  const named = (inline: MarkdownInline) => {
    const [block] = build([para(inline)], { mentionName: () => "Jeff" }).blocks ?? [];
    return block?.type === "paragraph" ? block.runs : [];
  };

  it("have the name that is known", () => {
    expect(named(mention)).toEqual([{ text: "@Jeff", link: `nostr:${npub}`, mention: true }]);
    expect(named(uri)).toEqual([{ text: "Jeff", link: `nostr:${npub}` }]);
  });

  it("have the beginning and end of the key otherwise", () => {
    expect(runsOf(mention)).toEqual([{ text: "@npub10el…jptg", link: `nostr:${npub}`, mono: true }]);
    const note = runsOf({ type: "nostrUri", entity: { hrp: "note", bech32: `note1${"q".repeat(58)}` } });
    expect(note).toEqual([{ text: "note1qqq…qqqq", mono: true }]);
  });
});

describe("blocks", () => {
  it("keep their shapes", () => {
    const { blocks } = build([
      { type: "heading", level: 2, inlines: [text("Title")] },
      para(text("Hello "), link("https://example.com/", "this")),
      { type: "codeBlock", kind: "fenced", info: "swift extra", content: "print(1)\n" },
      { type: "thematicBreak" },
      {
        type: "listBlock",
        kind: { type: "ordered", start: 3, delimiter: ")" },
        tight: true,
        items: [null, null, true].map((checked) => ({ blocks: [para(text("item"))], checked, blankLinesBefore: [] })),
      },
      { type: "mathBlock", content: "x" },
    ]);
    expect(blocks?.map((block) => block.type)).toEqual(["heading", "paragraph", "code", "rule", "list", "code"]);
    expect(blocks?.[2]).toEqual({ type: "code", text: "print(1)", language: "swift" });
    const list = blocks?.[4];
    expect(list?.type === "list" && list.items.map((item) => item.marker)).toEqual([
      { type: "ordered", label: "3)" },
      { type: "ordered", label: "4)" },
      { type: "task", done: true },
    ]);
  });

  it("write a table as lines and show what is folded", () => {
    const cell = (content: string) => ({ inlines: [text(content)] });
    const { blocks } = build([
      { type: "table", alignments: [], header: [cell("h1"), cell("h2")], rows: [[cell("a"), cell("b")]] },
      { type: "details", summary: [text("Spoiler")], open: false, body: [para(text("hidden"))], blankLinesBefore: [] },
    ]);
    expect(bodyText(blocks ?? [])).toBe("h1  h2\na  b\nSpoiler\nhidden");
    expect(blocks?.map((block) => block.type)).toEqual(["paragraph", "paragraph", "paragraph", "quote"]);
  });

  it("are none when there is nothing to see", () => {
    expect(build([]).blocks).toBeNull();
    expect(build([para(text("\u{202e}\u{200b}"))]).blocks).toBeNull();
    expect(build([para(text("   "))]).blocks).toBeNull();
  });
});

describe("what is bounded", () => {
  const ends = (blocks: Block[] | null) => expect(blocks?.at(-1)).toEqual({ type: "paragraph", runs: [{ text: "…" }] });

  it("is the number of characters", () => {
    const { blocks, truncated } = build([1, 2, 3].map(() => para(text("a".repeat(4000)))));
    expect(bodyText(blocks ?? []).replace(/[^a]/g, "")).toHaveLength(8000);
    expect(truncated).toBe(true);
    ends(blocks);
  });

  it("is the number of nodes, also of empty cells", () => {
    ends(build([para(...Array.from({ length: 5000 }, () => text("a")))]).blocks);
    const cells = Array.from({ length: 2000 }, () => ({ inlines: [] as MarkdownInline[] }));
    const { blocks } = build([
      para(text("intro")),
      { type: "table", alignments: [], header: [...cells, { inlines: [text("late")] }], rows: [] },
    ]);
    expect(bodyText(blocks ?? [])).toBe("intro\n…");
  });

  it("is how deep they are", () => {
    let block: MarkdownBlock = para(text("core"));
    for (let depth = 0; depth < 30; depth += 1) block = { type: "blockQuote", blocks: [para(text("q")), block], blankLinesBefore: [] };
    const depthOf = (blocks: Block[]): number =>
      Math.max(0, ...blocks.map((inner) => (inner.type === "quote" ? 1 + depthOf(inner.blocks) : 0)));
    const { blocks } = build([block]);
    expect(depthOf(blocks ?? [])).toBeLessThanOrEqual(maxDepth);
    ends(blocks);
  });

  it("is said when MDK cut the text", () => {
    expect(build([para(text("a"))], {}, true).truncated).toBe(true);
  });
});

describe("an excerpt", () => {
  it("keeps looks and blocks up to its end", () => {
    const blocks = build([
      para(text("one "), { type: "strong", children: [text("two")] }),
      { type: "blockQuote", blocks: [para(text("three"))], blankLinesBefore: [] },
      para(text("four")),
    ]).blocks ?? [];
    expect(excerpt(blocks, 6)).toEqual([{ type: "paragraph", runs: [{ text: "one " }, { text: "tw", bold: true }, { text: "…" }] }]);
    expect(bodyText(excerpt(blocks, 10))).toBe("one two\nth…");
    expect(bodyText(excerpt(blocks, 1000))).toBe(bodyText(blocks));
  });
});

describe("moments", () => {
  const say = (style: Parameters<typeof timestampText>[1], locale = "en-US", seconds = String(instant), now = instant) =>
    normal(timestampText(seconds, style, { now: now * 1000, locale, timeZone: "UTC" }));

  it("are written as the language does", () => {
    expect(say("shortTime")).toBe("1:05 PM");
    expect(say("longTime")).toBe("1:05:09 PM");
    expect(say("shortDate")).toBe("1/1/2026");
    expect(say("longDate")).toBe("January 1, 2026");
    expect(say("shortDateTime")).toBe("January 1, 2026 at 1:05 PM");
    expect(say("longDateTime")).toBe("Thursday, January 1, 2026 at 1:05 PM");
    expect(say("compactDateTime")).toBe("1/1/2026, 1:05 PM");
    expect(say("compactDateTimeSeconds")).toBe("1/1/2026, 1:05:09 PM");
    expect(say("shortTime", "de-DE")).toBe("13:05");
    expect(say("shortDateTime", "de-DE")).toBe("1. Januar 2026 um 13:05");
  });

  it("are relative to now in the largest whole unit", () => {
    const from = (seconds: number) => say("relative", "en-US", String(instant), instant + seconds);
    expect(from(7200)).toBe("2 hours ago");
    expect(from(-300)).toBe("in 5 minutes");
    expect(from(-59)).toBe("in 59 seconds");
    expect(from(86_400 * 1.5)).toBe("yesterday");
    expect(from(86_400 * 15)).toBe("2 weeks ago");
    expect(from(86_400 * 65)).toBe("2 months ago");
    expect(from(86_400 * 800)).toBe("2 years ago");
  });

  it("stay as written when no calendar can show them", () => {
    expect(say("relative", "en-US", "9223372036854775807")).toBe("<t:9223372036854775807:R>");
    expect(say("shortTime", "en-US", "-62135510401")).toBe("<t:-62135510401:t>");
    const [run] = runsOf({ type: "timestamp", unixSeconds: "9223372036854775807", style: "relative" });
    expect(run).toEqual({ text: "<t:9223372036854775807:R>" });
  });

  it("are in the text with the whole moment, and tracked when relative", () => {
    const built = build([para({ type: "timestamp", unixSeconds: String(instant), style: "relative" })]);
    const [block] = built.blocks ?? [];
    const run = block?.type === "paragraph" ? block.runs[0] : undefined;
    expect(run?.text).toBe("in 5 minutes");
    expect(normal(run?.moment ?? "")).toBe("Thursday, January 1, 2026 at 1:05 PM");
    expect(built.relativeSeconds).toEqual([instant]);
    const absolute = build([para({ type: "timestamp", unixSeconds: String(instant), style: "shortTime" })]);
    expect([absolute.hasMoments, absolute.relativeSeconds]).toEqual([true, []]);
    expect(build([para({ type: "text", content: "x" })]).hasMoments).toBe(false);
  });

  it("are tracked nearest first when there are many", () => {
    const many = Array.from({ length: 20 }, (_, index): MarkdownInline => ({
      type: "timestamp",
      unixSeconds: String(instant + (20 - index) * 1000),
      style: "relative",
    }));
    const { relativeSeconds } = build([para(...many)]);
    expect(relativeSeconds).toHaveLength(16);
    expect(relativeSeconds).toContain(instant + 1000);
  });

  it("are absolute where nothing refreshes them, and in full when spoken", () => {
    const moment = { now: 0, locale: "en-US", timeZone: "UTC" };
    expect(normal(staticTimestampText(String(instant), "relative", moment))).toBe("January 1, 2026 at 1:05 PM");
    expect(normal(spokenTimestamp(String(instant), moment))).toBe("Thursday, January 1, 2026 at 1:05 PM");
  });

  it("are refreshed just after they read differently", () => {
    const now = instant * 1000;
    expect(nextRefresh([], now)).toBeNull();
    expect(nextRefresh([instant - 45], now)).toBe(5500);
    expect(nextRefresh([instant + 330], now)).toBe(30_500);
    expect(nextRefresh([instant + 300], now)).toBe(1000);
    expect(nextRefresh([instant - 7200, instant - 130], now)).toBe(50_500);
  });

  it("follow the app's language in the device's region", () => {
    expect(displayLocale("en-US", "en-US")).toBe("en-US");
    expect(new Intl.Locale(displayLocale("de", "en-US")).region).toBe("US");
    expect(new Intl.Locale(displayLocale("de", "en-US")).hourCycle).toBe("h12");
    expect(displayLocale("not a locale", "en")).toBe("not a locale");
  });
});
