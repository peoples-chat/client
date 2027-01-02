// SPDX-License-Identifier: AGPL-3.0-only
// Messages of every kind, for tests. The fake does not parse Markdown, so their bodies are here as the core writes them
// (core/crates/rules/src/message_body.rs).
import type { BodyMarker, BodyRun, LinkTarget, MarkdownNostrEntity, MarkdownTimestampStyle, MessageBody } from "../../../backend/backend";
import { fakePeople } from "../../../backend/fake";
import type { FakeEvent } from "../../../backend/fake/conversations";
import { webLink } from "../../../backend/fake/fixtures";
import { pressed } from "../../../backend/fake/reactions";
import { plainRun } from "./plainBody";

const person = (index: number) => fakePeople[index] ?? { accountIdHex: "", npub: "", memberRef: "" };
export const [self, ana, ben, carla] = [person(0), person(1), person(2), person(3)];

/** A run, with where it leads instead of the link's place in the body. */
export type Piece = Omit<BodyRun, "link"> & { to?: LinkTarget };
type Look = Partial<Pick<BodyRun, "bold" | "italic" | "strike" | "mono" | "shaded" | "imageLink">>;
/** A block before its links have their places. */
export type Part =
  | { type: "paragraph"; runs: Piece[] }
  | { type: "heading"; level: number; runs: Piece[] }
  | { type: "code"; text: string; language: string | null }
  | { type: "quote"; blocks: Part[] }
  | { type: "list"; items: { marker: BodyMarker; blocks: Part[] }[]; tight: boolean }
  | { type: "rule" };

const piece = (content: string, more: Partial<Piece> = {}): Piece => {
  const { link: _, ...run } = plainRun(content);
  return { ...run, ...more };
};
export const text = (content: string, look: Look = {}): Piece => piece(content, look);
export const para = (...runs: Piece[]): Part => ({ type: "paragraph", runs });
const short = (bech32: string) => (bech32.length > 16 ? `${bech32.slice(0, 8)}…${bech32.slice(-4)}` : bech32);
const eventKinds = ["note", "nevent", "naddr"] as const;

/** Where an address leads, for those a fixture has: a page, a profile, a chat, or nowhere. */
export function linkTo(url: string): LinkTarget {
  if (/^https?:/.test(url)) return webLink(url);
  const npub = /^nostr:(npub1[a-z0-9]+)$/.exec(url)?.[1];
  const groupIdHex = /^marmot:\/\/chat\/((?:[0-9a-f]{32}){1,2})$/.exec(url)?.[1];
  const action: LinkTarget["action"] = npub ? { type: "openProfile", npub } : groupIdHex ? { type: "openChat", groupIdHex } : { type: "blocked" };
  return { url, action, display: url.replace(/^[a-z-]+:(\/\/)?/, "") };
}
export const link = (dest: string, label: string, look: Look = {}): Piece => piece(label, { ...look, to: linkTo(dest) });
/** An address written out. */
export const autolink = (url: string): Piece => link(url, url);
const entity = (entity: MarkdownNostrEntity, at: boolean): Piece =>
  piece((at ? "@" : "") + short(entity.bech32), {
    part: { type: "mention", entity, at },
    ...(entity.hrp === "npub" && { to: linkTo(`nostr:${entity.bech32}`) }),
  });
export const mention = ({ npub }: { npub: string }): Piece => entity({ hrp: "npub", bech32: npub }, true);
/** `nostr:` and a key or an event. */
export const nostrUri = (bech32: string): Piece =>
  entity({ hrp: eventKinds.find((kind) => bech32.startsWith(kind)) ?? "npub", bech32 }, false);
const letters: Partial<Record<MarkdownTimestampStyle, string>> = { longDateTime: "F", relative: "R", shortTime: "t" };
export const moment = (unixSeconds: number | string, style: MarkdownTimestampStyle): Piece =>
  piece(`<t:${unixSeconds}:${letters[style] ?? "f"}>`, { part: { type: "moment", unixSeconds: String(unixSeconds), style } });

/** A body of these blocks, with the links and what may be previewed as the core lists them. */
export function tokens(...parts: Part[]): MessageBody {
  const links: LinkTarget[] = [];
  let reference: string | null = null;
  const runs = (pieces: Piece[]): BodyRun[] =>
    pieces.map(({ to, ...run }) => {
      const named = run.part.type === "mention" ? run.part.entity : null;
      if (reference === null && named && eventKinds.some((kind) => kind === named.hrp)) reference = named.bech32;
      if (!to) return { ...run, link: null };
      const at = links.findIndex(({ url }) => url === to.url);
      return { ...run, link: at < 0 ? links.push(to) - 1 : at };
    });
  const blocks = (list: Part[]): MessageBody["blocks"] =>
    list.map((part) => {
      switch (part.type) {
        case "paragraph":
        case "heading":
          return { ...part, runs: runs(part.runs) };
        case "quote":
          return { ...part, blocks: blocks(part.blocks) };
        case "list":
          return { ...part, items: part.items.map((item) => ({ ...item, blocks: blocks(item.blocks) })) };
        default:
          return part;
      }
    });
  const body = blocks(parts);
  return {
    blocks: body,
    truncated: false,
    parsed: parts.length > 0,
    links,
    previewLinks: links.filter(({ url }) => /^https?:/i.test(url)).map(({ url }) => url),
    previewReference: reference === null ? null : { reference, viewer: webLink(`https://njump.me/${reference}`) },
  };
}
const item = (marker: BodyMarker, ...blocks: Part[]) => ({ marker, blocks });
const bold = { bold: true };

/** Seconds. */
export const meeting = Date.UTC(2026, 2, 6, 18, 30) / 1000;

const from = ({ accountIdHex }: { accountIdHex: string }, timeline: FakeEvent["timeline"], references: FakeEvent["references"] = {}): FakeEvent => ({
  timeline: { sender: accountIdHex, direction: accountIdHex === self.accountIdHex ? "sent" : "received", ...timeline },
  references,
});

export const markdownMessages = (): FakeEvent[] => [
  from(ana, {
    plaintext: "# Weekend…",
    body: tokens(
      { type: "heading", level: 1, runs: [text("Weekend")] },
      para(text("Bring "), text("warm clothes", bold), text(" and "), text("good shoes", { italic: true }), text(", "),
        text("no tent", { strike: true }), text(". The map: "), link("https://example.com/map", "the old trail"), text(".")),
      {
        type: "list", tight: true,
        items: [item({ type: "bullet" }, para(text("bread"))), item({ type: "task", done: true }, para(text("cheese"))),
          item({ type: "task", done: false }, para(text("a very long thing to bring that does not fit on one line of a bubble")))],
      },
      { type: "list", tight: true, items: [item({ type: "ordered", label: "3)" }, para(text("third"))), item({ type: "ordered", label: "4)" }, para(text("fourth")))] },
      { type: "quote", blocks: [para(text("No path is wrong.")), { type: "quote", blocks: [para(text("Some are longer."))] }] },
      { type: "rule" },
      { type: "code", text: "const tents = people.filter((person) => person.hasTent).length;", language: "ts" },
      // A table: a line for each row.
      para(text("Day", bold), text("  "), text("Hours", bold)),
      para(text("Saturday  6")),
    ),
  }, { mentions: [] }),
  from(self, {
    plaintext: "@Ana see …",
    body: tokens(
      para(mention(ana), text(" see "), link("https://example.com/plan", "the plan"), text(" with "), text("npm run hike", { mono: true, shaded: true }), text(".")),
      { type: "quote", blocks: [para(text("Meet at the station."))] },
      { type: "code", text: "46.5, 7.9", language: null },
    ),
  }, { mentions: [ana.accountIdHex] }),
  from(ben, {
    plaintext: "We meet …",
    body: tokens(
      para(text("We meet "), moment(meeting, "longDateTime"), text(", "), moment(meeting, "relative"), text(". Ask "), mention(ana), text(" or "),
        mention(carla), text(".")),
    ),
  }, { mentions: [ana.accountIdHex] }),
];

const sending = { sourceMessageIdHex: null };

const system = (change: object): FakeEvent =>
  from(ana, {
    kind: 1210,
    direction: "system",
    plaintext: "{}",
    body: tokens(),
    groupSystem: {
      provenance: "authenticatedGroupState", actorDisplayName: "Ana", subjectDisplayName: "Dan", systemType: "member_added",
      text: "", actorAccountIdHex: ana.accountIdHex, subjectAccountIdHex: carla.accountIdHex, name: null, oldName: null,
      oldRetentionSeconds: null, newRetentionSeconds: null, ...change,
    },
  });

const plain = (content: string) => ({ plaintext: content, body: tokens(para(text(content))) });

/** What its sender deleted keeps nothing. */
const deleted = { ...plain(""), deleted: true };

export const stateMessages = (): FakeEvent[] => [
  system({}),
  system({ systemType: "disappearing_timer_changed", newRetentionSeconds: 604_800, actorAccountIdHex: self.accountIdHex }),
  // Only a member's word: not shown.
  system({ provenance: "memberAuthored", text: "Everybody was removed" }),
  from(ana, { ...plain("Dinner at ours on Sunday?"), edit: { editCount: 1, latestEditMessageIdHex: "0a", editedAt: 1 } }, {
    reactions: pressed({
      totalCount: 8, totalKinds: 6, omittedKinds: 1,
      items: ["👍", "❤️", "😂", "🎉", "🙏"].map((emoji, index) => ({
        emoji, count: index + 1, reactors: [ben.accountIdHex], viewerReacted: index === 0, reactionMessageIdHex: null,
      })),
    }),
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
    kind: 4242, plaintext: '{"move":"e4"}', body: tokens(),
    tags: [["title", "Chess: 1. e4"], ["alt", "A move in a game of chess, for apps that can show it."]].map((values) => ({ values })),
  }),
  from(ben, { kind: 1068, plaintext: "Tea or coffee?", body: tokens() }),
  from(ben, { kind: 1201, plaintext: '{"text":"Reading the recipe","status":"thinking"}', body: tokens() }),
  from(ben, { kind: 1202, plaintext: '{"text":"Looked up the shop","name":"web_search","event_type":"tool_call"}', body: tokens() }),
  from(ben, { kind: 1202, plaintext: "no JSON", body: tokens() }),
  from(ben, { kind: 7, plaintext: "+", body: tokens() }),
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
    from(ana, { plaintext: lines.join("\n"), body: tokens(...lines.map((line) => para(text(line)))) }),
    from(ben, { plaintext: "word ".repeat(1800), body: tokens(para(text("word ".repeat(1800)))) }),
    from(self, plain(`https://example.com/${"a".repeat(300)}`)),
  ];
};
