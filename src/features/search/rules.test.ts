// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-mac/whitenoise-macTests (ConversationSearch, GlobalMessageSearchText, GlobalMessageSearchSelection and
// SearchMatchHighlight tests) and whitenoise-ios/whitenoise-iosTests (SharedMediaLibraryPresentation tests)
import { describe, expect, it } from "vitest";
import type { AttachmentEntry, TimelineMessageRecord } from "../../backend/backend";
import { t } from "../../i18n";
import {
  abbreviated,
  conversationMatches,
  corpusEntry,
  displayPosition,
  initialIndex,
  newerIndex,
  nextSelection,
  olderIndex,
  previousSelection,
  reanchoredIndex,
  reanchoredSelection,
} from "./engine";
import { takeHandOff, handOffSearch } from "./handOff";
import {
  compactSingleLine,
  fileItems,
  itemsOf,
  linkItems,
  monthSections,
  normalizedLink,
  subtitleOf,
  visualItems,
  voiceItems,
} from "./sharedMedia";
import { matches, matchRanges, snippet, stripBidiControls, tokens } from "./text";

describe("the words of a query", () => {
  it("are folded to lower case and cut at everything that is not a letter, mark or digit", () => {
    expect(tokens("  Lunch, at NOON?! ")).toEqual(["lunch", "at", "noon"]);
    expect(tokens("Café 42")).toEqual(["café", "42"]);
    expect(tokens("éclair")).toEqual(["éclair"]);
  });

  it("are none for a blank or punctuation-only query", () => {
    expect(tokens("   ")).toEqual([]);
    expect(tokens("?!… --")).toEqual([]);
  });

  it("all have to be in the text, in the order of the query", () => {
    expect(matches("Meet for lunch at noon?", tokens("lunch noon"))).toBe(true);
    expect(matches("Meet for lunch at noon?", tokens("noon lunch"))).toBe(false);
    expect(matches("Meet for lunch", tokens("lunch dinner"))).toBe(false);
    expect(matches("LUNCH", tokens("lunch"))).toBe(true);
    expect(matches("anything", [])).toBe(false);
  });
});

describe("a result's snippet", () => {
  it("has the first match, what is before and after it, on one line", () => {
    expect(snippet("Meet for\nlunch\tat noon", tokens("lunch"))).toEqual({
      leading: "Meet for ",
      match: "lunch",
      trailing: " at noon",
    });
  });

  it("finds the match without case or accents, and keeps the original text", () => {
    expect(snippet("Un CAFÉ noir", tokens("cafe")).match).toBe("CAFÉ");
  });

  it("keeps 32 characters before the match and 160 after it, and says what it left out", () => {
    const text = `${"a".repeat(40)} lunch ${"b".repeat(200)}`;
    const shown = snippet(text, tokens("lunch"));
    expect(shown.leading).toBe(`…${"a".repeat(31)} `);
    expect(shown.match).toBe("lunch");
    expect(shown.trailing).toBe(` ${"b".repeat(159)}…`);
  });

  it("is the start of the text when the first word is not there as such", () => {
    const long = "x".repeat(200);
    expect(snippet(long, tokens("zzz"))).toEqual({ leading: `${"x".repeat(160)}…`, match: "", trailing: "" });
  });

  it("has no text-direction controls", () => {
    expect(stripBidiControls("a‮b⁦c‏d")).toBe("abcd");
    expect(snippet("evil‮txt.exe lunch", tokens("lunch")).leading).toBe("eviltxt.exe ");
  });
});

describe("the marked words of the current match", () => {
  it("are every place of every word, in the text's own units", () => {
    expect(matchRanges("Lunch? lunch!", tokens("lunch"))).toEqual([
      [0, 5],
      [7, 12],
    ]);
    expect(matchRanges("😀 Café", tokens("cafe"))).toEqual([[3, 7]]);
  });
});

const record = (change: Partial<TimelineMessageRecord>): TimelineMessageRecord =>
  ({
    messageIdHex: "aa",
    sender: "BB",
    plaintext: "hello",
    kind: 9,
    deleted: false,
    invalidationStatus: null,
    timelineAt: 1,
    groupIdHex: "00",
    ...change,
  }) as TimelineMessageRecord;

describe("what a search looks at", () => {
  it("is a chat message that stands and has text", () => {
    expect(corpusEntry(record({}))).toEqual({ messageId: "aa", sender: "bb", searchableText: "hello" });
    expect(corpusEntry(record({ deleted: true }))).toBeNull();
    expect(corpusEntry(record({ invalidationStatus: "rejected" }))).toBeNull();
    expect(corpusEntry(record({ kind: 1068 }))).toBeNull();
    expect(corpusEntry(record({ plaintext: "  \n " }))).toBeNull();
    expect(corpusEntry(record({ messageIdHex: "" }))).toBeNull();
  });

  it("leaves out what the conversation does not show: blocked people and hidden messages", () => {
    const entries = [
      { messageId: "1", sender: "ana", searchableText: "lunch" },
      { messageId: "2", sender: "ben", searchableText: "lunch" },
      { messageId: "3", sender: "ana", searchableText: "lunch" },
    ];
    expect(conversationMatches(tokens("lunch"), entries)).toEqual(["1", "2", "3"]);
    expect(
      conversationMatches(tokens("lunch"), entries, { blockedSenders: new Set(["ben"]), hiddenMessageIds: new Set(["3"]) }),
    ).toEqual(["1"]);
    expect(conversationMatches([], entries)).toEqual([]);
  });
});

describe("the cursor through a conversation's matches", () => {
  it("starts on the newest match, which reads 1", () => {
    expect(initialIndex(0)).toBeNull();
    expect(initialIndex(3)).toBe(2);
    expect(displayPosition(2, 3)).toBe(1);
    expect(displayPosition(0, 3)).toBe(3);
  });

  it("steps to older and newer matches and stops at the ends instead of wrapping", () => {
    expect(olderIndex(2, 3)).toBe(1);
    expect(olderIndex(0, 3)).toBeNull();
    expect(newerIndex(1, 3)).toBe(2);
    expect(newerIndex(2, 3)).toBeNull();
  });

  it("lands on the newest match from no cursor, and never steps without matches", () => {
    expect(olderIndex(null, 3)).toBe(2);
    expect(newerIndex(null, 3)).toBe(2);
    expect(olderIndex(null, 0)).toBeNull();
    expect(newerIndex(5, 0)).toBeNull();
  });

  it("finds its message again after a recount, or has none", () => {
    expect(reanchoredIndex("b", ["a", "b", "c"])).toBe(1);
    expect(reanchoredIndex("x", ["a"])).toBeNull();
    expect(reanchoredIndex(null, ["a"])).toBeNull();
  });
});

describe("the keyboard in the results of all messages", () => {
  const ids = ["a", "b", "c"];
  it("goes down from nothing to the first, and stops at the last", () => {
    expect(nextSelection(null, ids)).toBe("a");
    expect(nextSelection("a", ids)).toBe("b");
    expect(nextSelection("c", ids)).toBe("c");
    expect(nextSelection("a", [])).toBeNull();
  });

  it("goes up and stops at the first; from nothing it stays nothing", () => {
    expect(previousSelection("c", ids)).toBe("b");
    expect(previousSelection("a", ids)).toBe("a");
    expect(previousSelection(null, ids)).toBeNull();
  });

  it("keeps the choice only while its message is among the results", () => {
    expect(reanchoredSelection("b", ids)).toBe("b");
    expect(reanchoredSelection("z", ids)).toBeNull();
  });
});

describe("a sender without a name", () => {
  it("is the start and the end of the key", () => {
    expect(abbreviated("0123456789abcdef")).toBe("01234567…cdef");
    expect(abbreviated("short")).toBe("short");
  });
});

describe("a result opens its chat with the query", () => {
  it("once, and only in that chat", () => {
    handOffSearch({ groupIdHex: "aa", messageIdHex: "m", query: "  lunch " });
    expect(takeHandOff("bb")).toBeNull();
    expect(takeHandOff("aa")).toEqual({ groupIdHex: "aa", messageIdHex: "m", query: "lunch" });
    expect(takeHandOff("aa")).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------------------------

const entry = (
  messageIdHex: string,
  category: AttachmentEntry["category"],
  timelineAt: number,
  change: Partial<AttachmentEntry> = {},
): AttachmentEntry =>
  ({
    messageIdHex,
    sourceMessageIdHex: messageIdHex,
    sender: "aa",
    timelineAt,
    receivedAt: timelineAt,
    sourceEpoch: "1",
    category,
    role: "shared",
    attachment: {
      type: "accepted",
      attachmentIndex: 0,
      reference: { fileName: `${messageIdHex}.bin`, mediaType: `${category}/x` },
    },
    ...change,
  }) as AttachmentEntry;

describe("the kinds of shared media", () => {
  const items = itemsOf([
    entry("p", "image", 10),
    entry("v", "video", 9),
    entry("a", "audio", 8),
    entry("f", "file", 7),
    entry("r", "rejected", 6, { attachment: { type: "rejected", attachmentIndex: 0, rejection: { kind: "missingField", detail: "" } } }),
    entry("e", "image", 5, { role: "inlineEmoji" }),
  ]);

  it("leave out the pictures of custom emoji", () => {
    expect(items.map(({ id }) => id)).toEqual(["p:0", "v:0", "a:0", "f:0", "r:0"]);
  });

  it("are pictures and videos, voice, and the rest as files, rejected ones too", () => {
    expect(visualItems(items).map(({ id }) => id)).toEqual(["p:0", "v:0"]);
    expect(voiceItems(items).map(({ id }) => id)).toEqual(["a:0"]);
    expect(fileItems(items).map(({ id }) => id)).toEqual(["f:0", "r:0"]);
  });

  it("say their type and how long ago under a voice message or a file", () => {
    const [audio] = voiceItems(items);
    expect(subtitleOf(audio!, t, () => "5m")).toBe("audio/x · 5m");
    expect(subtitleOf({ ...audio!, timestamp: 0, mediaType: " " }, t, () => "")).toBe("Attachment");
  });
});

describe("months of shared media", () => {
  const at = (iso: string) => Date.parse(iso) / 1000;
  it("follow each other as MDK gave the items, also when a date goes back, and undated ones are Recent", () => {
    const items = itemsOf([
      entry("a", "image", at("2026-11-20T12:00:00Z")),
      entry("b", "image", at("2026-11-02T12:00:00Z")),
      entry("c", "image", at("2026-10-15T12:00:00Z")),
      entry("d", "image", at("2026-11-01T12:00:00Z")),
      entry("e", "image", 0),
    ]);
    const sections = monthSections(items, "en", t, "UTC");
    expect(sections.map(({ title, items }) => [title, items.map(({ id }) => id)])).toEqual([
      ["November 2026", ["a:0", "b:0"]],
      ["October 2026", ["c:0"]],
      ["November 2026", ["d:0"]],
      ["Recent", ["e:0"]],
    ]);
  });
});

describe("links of the messages", () => {
  it("are http and https words, without the punctuation around them", () => {
    expect(normalizedLink("(https://example.com/a).")).toBe("https://example.com/a");
    expect(normalizedLink("[x](https://example.com/b)")).toBe("https://example.com/b");
    expect(normalizedLink("<HTTP://Example.com>")).toBe("HTTP://Example.com");
    expect(normalizedLink("ftp://example.com")).toBeNull();
    expect(normalizedLink("example.com")).toBeNull();
    expect(normalizedLink("https://")).toBeNull();
    expect(normalizedLink(`https://example.com/${"a".repeat(2048)}`)).toBeNull();
  });

  it("come from chat messages only, newest first, each once per message, and flag a host that may mislead", () => {
    const links = linkItems([
      { messageIdHex: "2", kind: 9, content: "see https://a.example and https://A.example again", timelineAt: 2 },
      { messageIdHex: "1", kind: 9, content: "https://xn--80ak6aa92e.com", timelineAt: 1 },
      { messageIdHex: "0", kind: 1068, content: "https://poll.example", timelineAt: 0 },
    ]);
    expect(links.map(({ url, messageIdHex }) => [messageIdHex, url])).toEqual([
      ["2", "https://a.example"],
      ["1", "https://xn--80ak6aa92e.com"],
    ]);
    expect(links.map(({ internationalizedHost }) => internationalizedHost)).toEqual([false, true]);
  });

  it("are shown on one line, without invisible characters, and at most 120 characters long", () => {
    expect(compactSingleLine("a​b\n c", 120)).toBe("ab c");
    expect(compactSingleLine("x".repeat(130), 120)).toBe(`${"x".repeat(119)}…`);
    expect(compactSingleLine("  ", 10)).toBeNull();
  });
});
