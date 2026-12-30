// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios: MarkdownMessageBuilderTests and MarkdownTimestampTests. What the core decides of a body (its looks,
// links and bounds) is tested there: core/crates/rules/src/message_body_tests.rs.
import { describe, expect, it } from "vitest";
import { link, mention, moment, nostrUri, type Part, type Piece, para, text, tokens } from "./fixtures";
import { bodyText, buildMarkdown, type BuildContext, excerpt, type Run } from "./markdown";
import { displayLocale, nextRefresh, spokenTimestamp, staticTimestampText, timestampText } from "./timestamps";

const instant = 1_767_272_709; // 2026-01-01 13:05:09 UTC, a Thursday
const context: BuildContext = {
  now: (instant - 300) * 1000,
  locale: "en-US",
  timeZone: "UTC",
  mentionName: () => null,
  imageLabel: "Image",
};

const build = (parts: Part[], change: Partial<BuildContext> = {}, truncated = false) =>
  buildMarkdown({ ...tokens(...parts), truncated }, { ...context, ...change });
const runsOf = (pieces: Piece[], change: Partial<BuildContext> = {}): Run[] => {
  const [first] = build([para(...pieces)], change).blocks ?? [];
  return first?.type === "paragraph" ? first.runs : [];
};
const npub = "npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg";
const normal = (value: string) => value.replace(/[\u{202f}\u{a0}]/gu, " ");

describe("the body of a message", () => {
  it("is drawn with the looks and links the core gave it", () => {
    const address = "https://example.com/x";
    const runs = runsOf([text("a"), text("b", { bold: true, italic: true }), text("c", { mono: true, shaded: true }), link(address, "d", { strike: true })]);
    expect(runs).toEqual([
      { text: "a" },
      { text: "b", bold: true, italic: true },
      { text: "c", mono: true, shaded: true },
      { text: "d", strike: true, link: expect.objectContaining({ url: address, action: expect.objectContaining({ type: "confirmExternal" }) }) },
    ]);
    const { blocks } = build([{ type: "heading", level: 7, runs: [text("Title")] }, { type: "rule" }, { type: "code", text: "x", language: null }]);
    expect(blocks).toEqual([{ type: "heading", level: 3, runs: [{ text: "Title" }] }, { type: "rule" }, { type: "code", text: "x", language: null }]);
  });

  it("has the page's word for a picture without a description", () => {
    const address = "https://example.com/pic.png";
    const picture: Piece = { ...link(address, "", { imageLink: true }), part: { type: "imageLabel" } };
    expect(runsOf([picture])).toEqual([{ text: "Image", link: expect.objectContaining({ url: address }), imageLink: true }]);
  });

  it("is none when there is nothing to see, and says when it was cut", () => {
    expect(build([]).blocks).toBeNull();
    expect(build([para(text("a"))], {}, true).truncated).toBe(true);
  });
});

describe("mentions", () => {
  const jeff = { mentionName: () => "Jeff" };
  const profile = expect.objectContaining({ url: `nostr:${npub}`, action: { type: "openProfile", npub } });

  it("have the name that is known, made safe", () => {
    expect(runsOf([mention({ npub })], jeff)).toEqual([{ text: "@Jeff", link: profile, mention: true }]);
    expect(runsOf([nostrUri(npub)], jeff)).toEqual([{ text: "Jeff", link: profile }]);
    expect(runsOf([mention({ npub })], { mentionName: () => "Je\u{202e}ff\u{200b}" })[0]?.text).toBe("@Jeff");
  });

  it("have the beginning and end of the key otherwise, as the core wrote them", () => {
    expect(runsOf([mention({ npub })])).toEqual([{ text: "@npub10el…jptg", link: profile, mono: true }]);
    expect(runsOf([nostrUri(`note1${"q".repeat(58)}`)])).toEqual([{ text: "note1qqq…qqqq", mono: true }]);
  });

  it("of something that is nobody are named in bold, and are no mention", () => {
    const note = `note1${"q".repeat(58)}`;
    const at: Piece = { ...nostrUri(note), part: { type: "mention", entity: { hrp: "note", bech32: note }, at: true } };
    expect(runsOf([at], { mentionName: () => "A note" })).toEqual([{ text: "@A note", bold: true }]);
  });
});

describe("an excerpt", () => {
  it("keeps looks and blocks up to its end", () => {
    const blocks = build([para(text("one "), text("two", { bold: true })), { type: "quote", blocks: [para(text("three"))] }, para(text("four"))]).blocks ?? [];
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
    const [run] = runsOf([moment("9223372036854775807", "relative")]);
    expect(run).toEqual({ text: "<t:9223372036854775807:R>" });
  });

  it("are in the text with the whole moment, and tracked when relative", () => {
    const built = build([para(moment(instant, "relative"))]);
    const [block] = built.blocks ?? [];
    const run = block?.type === "paragraph" ? block.runs[0] : undefined;
    expect(run?.text).toBe("in 5 minutes");
    expect(normal(run?.moment ?? "")).toBe("Thursday, January 1, 2026 at 1:05 PM");
    expect(built.relativeSeconds).toEqual([instant]);
    const absolute = build([para(moment(instant, "shortTime"))]);
    expect([absolute.hasMoments, absolute.relativeSeconds]).toEqual([true, []]);
    expect(build([para(text("x"))]).hasMoments).toBe(false);
  });

  it("are tracked nearest first when there are many", () => {
    const many = Array.from({ length: 20 }, (_, index) => moment(instant + (20 - index) * 1000, "relative"));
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
