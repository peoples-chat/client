// SPDX-License-Identifier: AGPL-3.0-only
// Messages of every kind, for tests. The fake does not parse Markdown, so it is here as MDK's parser writes it.
import type { MarkdownBlock, MarkdownDocument, MarkdownInline } from "../../../backend/backend";
import { fakePeople } from "../../../backend/fake";
import type { FakeEvent } from "../../../backend/fake/conversations";

const person = (index: number) => fakePeople[index] ?? { accountIdHex: "", npub: "", memberRef: "" };
export const [self, ana, ben, carla] = [person(0), person(1), person(2), person(3)];

export const text = (content: string): MarkdownInline => ({ type: "text", content });
export const para = (...inlines: MarkdownInline[]): MarkdownBlock => ({ type: "paragraph", inlines });
export const tokens = (...blocks: MarkdownBlock[]): MarkdownDocument => ({
  blocks,
  truncated: false,
  blankLinesBefore: blocks.map(() => 0),
});
const strong = (content: string): MarkdownInline => ({ type: "strong", children: [text(content)] });
export const link = (dest: string, label: string): MarkdownInline => ({
  type: "link",
  dest,
  title: null,
  children: [text(label)],
  classification: "web",
});
export const mention = ({ npub }: { npub: string }): MarkdownInline => ({
  type: "nostrMention",
  entity: { hrp: "npub", bech32: npub },
});
const item = (checked: boolean | null, ...blocks: MarkdownBlock[]) => ({ blocks, checked, blankLinesBefore: [0] });
const cell = (content: string) => ({ inlines: [text(content)] });

/** Seconds. */
export const meeting = Date.UTC(2026, 2, 6, 18, 30) / 1000;

const from = ({ accountIdHex }: { accountIdHex: string }, timeline: FakeEvent["timeline"], references: FakeEvent["references"] = {}): FakeEvent => ({
  timeline: { sender: accountIdHex, direction: accountIdHex === self.accountIdHex ? "sent" : "received", ...timeline },
  references,
});

export const markdownMessages = (): FakeEvent[] => [
  from(ana, {
    plaintext: "# Weekend…",
    contentTokens: tokens(
      { type: "heading", level: 1, inlines: [text("Weekend")] },
      para(text("Bring "), strong("warm clothes"), text(" and "), { type: "emph", children: [text("good shoes")] }, text(", "),
        { type: "strikethrough", children: [text("no tent")] }, text(". The map: "), link("https://example.com/map", "the old trail"), text(".")),
      {
        type: "listBlock", kind: { type: "bullet", marker: "-" }, tight: true,
        items: [item(null, para(text("bread"))), item(true, para(text("cheese"))), item(false, para(text("a very long thing to bring that does not fit on one line of a bubble")))],
      },
      { type: "listBlock", kind: { type: "ordered", start: 3, delimiter: ")" }, tight: true, items: [item(null, para(text("third"))), item(null, para(text("fourth")))] },
      { type: "blockQuote", blocks: [para(text("No path is wrong.")), { type: "blockQuote", blocks: [para(text("Some are longer."))], blankLinesBefore: [0] }], blankLinesBefore: [0, 0] },
      { type: "thematicBreak" },
      { type: "codeBlock", kind: "fenced", info: "ts", content: "const tents = people.filter((person) => person.hasTent).length;\n" },
      { type: "table", alignments: ["none", "none"], header: [cell("Day"), cell("Hours")], rows: [[cell("Saturday"), cell("6")]] },
    ),
  }, { mentions: [] }),
  from(self, {
    plaintext: "@Ana see …",
    contentTokens: tokens(
      para(mention(ana), text(" see "), link("https://example.com/plan", "the plan"), text(" with "), { type: "code", content: "npm run hike" }, text(".")),
      { type: "blockQuote", blocks: [para(text("Meet at the station."))], blankLinesBefore: [0] },
      { type: "codeBlock", kind: "indented", info: "", content: "46.5, 7.9\n" },
    ),
  }, { mentions: [ana.accountIdHex] }),
  from(ben, {
    plaintext: "We meet …",
    contentTokens: tokens(
      para(text("We meet "), { type: "timestamp", unixSeconds: String(meeting), style: "longDateTime" }, text(", "),
        { type: "timestamp", unixSeconds: String(meeting), style: "relative" }, text(". Ask "), mention(ana), text(" or "), mention(carla), text(".")),
    ),
  }, { mentions: [ana.accountIdHex] }),
];

const sending = { sourceMessageIdHex: null };

const system = (change: object): FakeEvent =>
  from(ana, {
    kind: 1210,
    direction: "system",
    plaintext: "{}",
    contentTokens: tokens(),
    groupSystem: {
      provenance: "authenticatedGroupState", actorDisplayName: "Ana", subjectDisplayName: "Dan", systemType: "member_added",
      text: "", actorAccountIdHex: ana.accountIdHex, subjectAccountIdHex: carla.accountIdHex, name: null, oldName: null,
      oldRetentionSeconds: null, newRetentionSeconds: null, ...change,
    },
  });

const plain = (content: string) => ({ plaintext: content, contentTokens: tokens(para(text(content))) });

/** What its sender deleted keeps nothing. */
const deleted = { ...plain(""), deleted: true };

export const stateMessages = (): FakeEvent[] => [
  system({}),
  system({ systemType: "disappearing_timer_changed", newRetentionSeconds: 604_800, actorAccountIdHex: self.accountIdHex }),
  // Only a member's word: not shown.
  system({ provenance: "memberAuthored", text: "Everybody was removed" }),
  from(ana, { ...plain("Dinner at ours on Sunday?"), edit: { editCount: 1, latestEditMessageIdHex: "0a", editedAt: 1 } }, {
    reactions: {
      totalCount: 8, totalKinds: 6, omittedKinds: 1,
      items: ["👍", "❤️", "😂", "🎉", "🙏"].map((emoji, index) => ({
        emoji, count: index + 1, reactors: [ben.accountIdHex], viewerReacted: index === 0, reactionMessageIdHex: null,
      })),
    },
  }),
  from(ana, plain("I am cooking.")),
  from(self, plain("Count me in.")),
  from(self, { ...plain("I will bring dessert."), ...sending }),
  from(self, { ...plain("And a friend."), ...sending, invalidationStatus: "local_publish_failed" }),
  from(ben, { ...deleted, deletionSource: "author" }),
  from(self, { ...deleted, deletionSource: "author" }),
  from(ben, { ...deleted, deletionSource: "admin" }),
  from(ben, { ...plain("Buy my coins"), hasReports: true }),
  from(ana, plain("🎉")),
  from(ben, {
    kind: 4242, plaintext: '{"move":"e4"}', contentTokens: tokens(),
    tags: [["title", "Chess: 1. e4"], ["alt", "A move in a game of chess, for apps that can show it."]].map((values) => ({ values })),
  }),
  from(ben, { kind: 1068, plaintext: "Tea or coffee?", contentTokens: tokens() }),
  from(ben, { kind: 1201, plaintext: '{"text":"Reading the recipe","status":"thinking"}', contentTokens: tokens() }),
  from(ben, { kind: 1202, plaintext: '{"text":"Looked up the shop","name":"web_search","event_type":"tool_call"}', contentTokens: tokens() }),
  from(ben, { kind: 1202, plaintext: "no JSON", contentTokens: tokens() }),
  from(ben, { kind: 7, plaintext: "+", contentTokens: tokens() }),
  from(ben, {
    ...plain("The shopping list"),
    media: [
      { type: "accepted", attachmentIndex: 0, reference: { fileName: "shopping.pdf" } as never },
      { type: "rejected", attachmentIndex: 1, rejection: { kind: "unsupportedFormat", detail: "" } },
    ],
  }),
];

export const longMessages = (): FakeEvent[] => {
  const lines = Array.from({ length: 20 }, (_, index) => `Line ${index + 1} of a long story about a walk in the hills.`);
  return [
    from(ana, { plaintext: lines.join("\n"), contentTokens: tokens(...lines.map((line) => para(text(line)))) }),
    from(ben, { plaintext: "word ".repeat(1800), contentTokens: tokens(para(text("word ".repeat(1800)))) }),
    from(self, plain(`https://example.com/${"a".repeat(300)}`)),
  ];
};
