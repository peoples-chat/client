// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MarkdownMessageModel.swift
// From the Markdown MDK parsed to what a bubble draws. The text is made safe here and the whole is bounded: how many
// characters, how many nodes, how deep.
import type { MarkdownBlock, MarkdownDocument, MarkdownInline } from "../../../backend/backend";
import { allowedLink } from "./links";
import { graphemePrefix, graphemeSuffix, maxMessageLength, scalarBudget, scalarPrefix, textRun } from "./sanitize";
import { renderableSeconds, spokenTimestamp, staticTimestampText, type TimestampContext, timestampText } from "./timestamps";

export type MarkdownNostrEntity = Extract<MarkdownInline, { type: "nostrMention" }>["entity"];
type MarkdownTableRow = Extract<MarkdownBlock, { type: "table" }>["header"];
type MarkdownList = Extract<MarkdownBlock, { type: "listBlock" }>;

/** A piece of text with one look. */
export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  mono?: boolean;
  /** Behind it, as of code. */
  shaded?: boolean;
  mention?: boolean;
  link?: string;
  /** The link is an image's: it is named and never loaded. */
  imageLink?: boolean;
  /** What a moment is in full. */
  moment?: string;
}

export type Marker = { type: "bullet" } | { type: "ordered"; label: string } | { type: "task"; done: boolean };

export interface ListItem {
  marker: Marker;
  blocks: Block[];
}

export type Block =
  | { type: "paragraph"; runs: Run[] }
  | { type: "heading"; level: 1 | 2 | 3; runs: Run[] }
  | { type: "code"; text: string; language: string | null }
  | { type: "quote"; blocks: Block[] }
  | { type: "list"; items: ListItem[]; tight: boolean }
  | { type: "rule" };

/** The name of whom a mention is of; `null` when it is not known. */
export type MentionName = (entity: MarkdownNostrEntity) => string | null;

export interface BuildContext extends TimestampContext {
  mentionName: MentionName;
  /** What an image without a description is called. */
  imageLabel: string;
  /** For text that is not refreshed. */
  staticTimestamps?: boolean;
}

export interface BuiltMarkdown {
  /** `null`: nothing to see, show the plain text. */
  blocks: Block[] | null;
  truncated: boolean;
  /** The relative moments shown, to refresh them. */
  relativeSeconds: number[];
  /** Any moment is written as this device does, and anew when that changes. */
  hasMoments: boolean;
}

export const maxNodes = 2000;
export const maxDepth = 24;
const maxTrackedMoments = 16;
const ellipsis = "…";

export function shortBech32(bech32: string): string {
  const clean = boundedRun(bech32, 64).text;
  return graphemePrefix(clean, 16).cut
    ? `${graphemePrefix(clean, 8).text}${ellipsis}${graphemeSuffix(clean, 4)}`
    : clean;
}

function boundedRun(raw: string, max: number): { text: string; cut: boolean } {
  const bounded = scalarPrefix(raw, max * scalarBudget);
  return { text: textRun(bounded.text), cut: bounded.cut };
}

const hasText = (runs: Run[]) => runs.some(({ text }) => /\S/u.test(text));
const textOf = (runs: Run[]) => runs.map(({ text }) => text).join("");

type Style = Omit<Run, "text">;

export function buildMarkdown(document: MarkdownDocument, context: BuildContext): BuiltMarkdown {
  const builder = new Builder(context);
  const blocks = builder.blocks(document.blocks, 0);
  const truncated = builder.truncated || document.truncated;
  if (blocks.length === 0) return { blocks: null, truncated, relativeSeconds: [], hasMoments: false };
  if (builder.truncated) blocks.push({ type: "paragraph", runs: [{ text: ellipsis }] });
  return { blocks, truncated, relativeSeconds: builder.moments, hasMoments: builder.hasMoments };
}

class Builder {
  truncated = false;
  moments: number[] = [];
  hasMoments = false;
  private characters = maxMessageLength;
  private nodes = maxNodes;

  constructor(private readonly context: BuildContext) {}

  private takeNode(): boolean {
    if (this.nodes > 0) {
      this.nodes -= 1;
      return true;
    }
    this.truncated = true;
    return false;
  }

  private take(text: string): string {
    const kept = graphemePrefix(text, this.characters);
    if (kept.cut) this.truncated = true;
    this.characters -= kept.count;
    return kept.text;
  }

  private takeSafe(raw: string): string {
    if (this.characters <= 0) {
      if (raw !== "") this.truncated = true;
      return "";
    }
    const run = boundedRun(raw, this.characters);
    if (run.cut) this.truncated = true;
    return this.take(run.text);
  }

  blocks(source: MarkdownBlock[], depth: number): Block[] {
    if (depth >= maxDepth) {
      this.truncated = true;
      return [];
    }
    const out: Block[] = [];
    for (const block of source) {
      if (!this.takeNode()) break;
      this.block(block, depth, out);
    }
    return out;
  }

  private block(block: MarkdownBlock, depth: number, out: Block[]) {
    const paragraph = (runs: Run[]) => {
      if (hasText(runs)) out.push({ type: "paragraph", runs });
    };
    const quote = (blocks: Block[]) => {
      if (blocks.length > 0) out.push({ type: "quote", blocks });
    };
    switch (block.type) {
      case "paragraph":
        return paragraph(this.line(block.inlines));
      case "heading": {
        const runs = this.line(block.inlines);
        const level = block.level <= 1 ? 1 : block.level === 2 ? 2 : 3;
        if (hasText(runs)) out.push({ type: "heading", level, runs });
        return;
      }
      case "thematicBreak":
        out.push({ type: "rule" });
        return;
      case "codeBlock": {
        const word = block.kind === "fenced" ? boundedRun(block.info, 40).text.trim().split(/\s+/u)[0] : "";
        return this.code(block.content, word ? graphemePrefix(word, 40).text : null, out);
      }
      case "mathBlock":
        return this.code(block.content, null, out);
      case "blockQuote":
        return quote(this.blocks(block.blocks, depth + 1));
      case "listBlock": {
        const items = this.items(block, depth);
        if (items.length > 0) out.push({ type: "list", items, tight: block.tight });
        return;
      }
      case "table":
        // A bubble is too narrow for a table: a line for each row.
        if (!this.takeNode()) return;
        paragraph(this.row(block.header, true));
        for (const row of block.rows) {
          if (!this.takeNode()) return;
          paragraph(this.row(row, false));
        }
        return;
      case "details":
        paragraph(this.line(block.summary, { bold: true }, depth));
        // What is folded is shown too.
        return quote(this.blocks(block.body, depth + 1));
    }
  }

  private code(content: string, language: string | null, out: Block[]) {
    const text = this.takeSafe(content).replace(/\n+$/, "");
    if (/\S/u.test(text)) out.push({ type: "code", text, language });
  }

  private items({ kind, items }: MarkdownList, depth: number): ListItem[] {
    const out: ListItem[] = [];
    for (const [index, item] of items.entries()) {
      if (!this.takeNode()) break;
      const blocks = this.blocks(item.blocks, depth + 1);
      if (blocks.length === 0) continue;
      const marker: Marker =
        item.checked !== null
          ? { type: "task", done: item.checked }
          : kind.type === "bullet"
            ? { type: "bullet" }
            : { type: "ordered", label: `${kind.start + index}${kind.delimiter === ")" ? ")" : "."}` };
      out.push({ marker, blocks });
    }
    return out;
  }

  private row(cells: MarkdownTableRow, bold: boolean): Run[] {
    const out: Run[] = [];
    for (const [index, cell] of cells.entries()) {
      if (!this.takeNode()) break;
      if (index > 0 && out.length > 0) out.push({ text: this.take("  ") });
      this.inlines(cell.inlines, out, bold ? { bold } : {}, 0);
    }
    return out;
  }

  private line(inlines: MarkdownInline[], style: Style = {}, depth = 0): Run[] {
    const out: Run[] = [];
    this.inlines(inlines, out, style, depth);
    return out;
  }

  /** Whether there is text of it. */
  private inlines(source: MarkdownInline[], out: Run[], style: Style, depth: number): boolean {
    if (depth >= maxDepth) {
      this.truncated = true;
      return false;
    }
    let emitted = false;
    for (const inline of source) {
      if (!this.takeNode()) break;
      emitted = this.inline(inline, out, style, depth) || emitted;
    }
    return emitted;
  }

  private inline(inline: MarkdownInline, out: Run[], style: Style, depth: number): boolean {
    const nested = (children: MarkdownInline[], change: Style) =>
      this.inlines(children, out, { ...style, ...change }, depth + 1);
    /** Inside a link its own destination wins. */
    const linked = (link: string | null): Style => (style.link === undefined && link !== null ? { link } : {});
    switch (inline.type) {
      case "text":
        return this.append(inline.content, out, style);
      case "softBreak":
        return this.space(" ", out);
      case "hardBreak":
        return this.space("\n", out);
      case "code":
      case "math":
        return this.append(inline.content, out, { ...style, mono: true, shaded: true });
      case "emph":
        return nested(inline.children, { italic: true });
      case "strong":
        return nested(inline.children, { bold: true });
      case "strikethrough":
        return nested(inline.children, { strike: true });
      case "link":
        return nested(inline.children, linked(allowedLink(inline.dest, inline.classification)));
      case "image": {
        // Never loaded: that would tell its host who reads this.
        const link = linked(allowedLink(inline.dest, inline.classification));
        const change: Style = link.link === undefined ? {} : { ...link, imageLink: true };
        return nested(inline.alt, change) || this.append(this.context.imageLabel, out, { ...style, ...change });
      }
      case "autolink": {
        const { url, kind } = inline;
        const address = kind === "email" && !/^mailto:/i.test(url) ? `mailto:${url}` : kind === "www" ? `https://${url}` : url;
        return this.append(url, out, { ...style, ...linked(allowedLink(address, inline.classification)) });
      }
      case "nostrMention":
        return this.entity(inline.entity, "@", out, { ...style, ...linked(profileLink(inline.entity)) });
      case "nostrUri":
        return this.entity(inline.entity, "", out, { ...style, ...linked(profileLink(inline.entity)) });
      case "timestamp":
        return this.timestamp(inline.unixSeconds, inline.style, out, style);
    }
  }

  private entity(entity: MarkdownNostrEntity, prefix: string, out: Run[], style: Style): boolean {
    const name = this.context.mentionName(entity);
    if (name === null) return this.append(prefix + shortBech32(entity.bech32), out, { ...style, mono: true });
    const mention = prefix !== "" && isProfile(entity);
    const look: Style = mention ? { mention } : prefix !== "" ? { bold: true } : {};
    return this.append(prefix + name, out, { ...style, ...look });
  }

  private timestamp(unixSeconds: string, style: Parameters<typeof timestampText>[1], out: Run[], look: Style): boolean {
    const { context } = this;
    if (context.staticTimestamps) {
      return this.appendTrusted(staticTimestampText(unixSeconds, style, context), out, look);
    }
    const text = timestampText(unixSeconds, style, context);
    const seconds = renderableSeconds(unixSeconds);
    if (seconds === null) return this.appendTrusted(text, out, look);
    this.hasMoments = true;
    if (style === "relative") this.track(seconds);
    return this.appendTrusted(text, out, { ...look, shaded: true, moment: spokenTimestamp(unixSeconds, context) });
  }

  /** Of too many, those nearest to now, which change first. */
  private track(seconds: number) {
    if (this.moments.includes(seconds)) return;
    const now = this.context.now / 1000;
    this.moments = [...this.moments, seconds]
      .sort((a, b) => Math.abs(a - now) - Math.abs(b - now))
      .slice(0, maxTrackedMoments);
  }

  private append(raw: string, out: Run[], style: Style): boolean {
    return push(out, this.takeSafe(raw), style);
  }

  /** This device's own text: in some languages it has marks that a message may not have. */
  private appendTrusted(text: string, out: Run[], style: Style): boolean {
    return push(out, this.take(text), style);
  }

  /** At most one blank line, and nothing before the text. */
  private space(piece: string, out: Run[]): boolean {
    const text = textOf(out.slice(-2));
    if (text === "" || (piece === "\n" ? text.endsWith("\n\n") : /[ \n]$/.test(text))) return false;
    return push(out, this.take(piece), {});
  }
}

function push(out: Run[], text: string, style: Style): boolean {
  if (text === "") return false;
  out.push({ text, ...style });
  return true;
}

const isProfile = ({ hrp }: MarkdownNostrEntity) => hrp === "npub" || hrp === "nprofile";
const profileLink = (entity: MarkdownNostrEntity) =>
  isProfile(entity) ? allowedLink(`nostr:${boundedRun(entity.bech32, 512).text}`) : null;

/** The text of each line that stands alone; a rule is one, without words. */
export function textFields(blocks: Block[], rules: boolean): string[] {
  return blocks.flatMap((block) => {
    switch (block.type) {
      case "paragraph":
      case "heading":
        return [textOf(block.runs)];
      case "code":
        return [block.text];
      case "quote":
        return textFields(block.blocks, rules);
      case "list":
        return block.items.flatMap((item) => textFields(item.blocks, rules));
      case "rule":
        return rules ? ["\u{fffc}"] : [];
    }
  });
}

export const bodyText = (blocks: Block[]) => textFields(blocks, true).join("\n");

/** The beginning, as many characters of `bodyText`, with its look and its blocks. */
export function excerpt(blocks: Block[], budget: number): Block[] {
  let remaining = budget;
  let hasField = false;

  const begin = () => {
    if (hasField) remaining -= 1;
    hasField = true;
  };
  const consume = (count: number, more: boolean) => {
    remaining -= count;
    // With one character left there is room for the line break alone.
    if (remaining === 1 && more) remaining = 0;
  };

  function runsPrefix(runs: Run[], more: boolean): Run[] {
    begin();
    const kept: Run[] = [];
    let room = Math.max(0, remaining);
    let count = 0;
    for (const run of runs) {
      const part = graphemePrefix(run.text, room);
      if (part.text !== "") kept.push({ ...run, text: part.text });
      room -= part.count;
      count += part.count;
      if (part.cut) break;
    }
    consume(count, more);
    return remaining > 0 ? runs : [...kept, { text: ellipsis }];
  }

  function prefix(source: Block[], following: boolean): Block[] {
    const out: Block[] = [];
    for (const [index, block] of source.entries()) {
      if (remaining <= 0) break;
      const more = following || index + 1 < source.length;
      switch (block.type) {
        case "paragraph":
        case "heading":
          out.push({ ...block, runs: runsPrefix(block.runs, more) });
          break;
        case "code":
          out.push({ ...block, text: textOf(runsPrefix([{ text: block.text }], more)) });
          break;
        case "quote":
          out.push({ ...block, blocks: prefix(block.blocks, more) });
          break;
        case "list": {
          const items: ListItem[] = [];
          for (const [at, item] of block.items.entries()) {
            if (remaining <= 0) break;
            items.push({ ...item, blocks: prefix(item.blocks, more || at + 1 < block.items.length) });
          }
          out.push({ ...block, items });
          break;
        }
        case "rule":
          begin();
          consume(1, more);
          out.push(block);
      }
    }
    return out;
  }

  return prefix(blocks, false);
}
