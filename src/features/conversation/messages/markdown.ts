// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MarkdownMessageModel.swift (what it writes
// itself: names, moments and the word for a picture)
// What a bubble draws. The core makes the body of a message: its text made safe and bounded, its looks, and each link
// with what pressing it does (core/crates/rules/src/message_body.rs). Three things are written here, as only the page
// has them: the name of somebody mentioned, a moment in the reader's language and time zone, and the word for a picture
// without a description.
import type { BodyBlock, BodyRun, LinkTarget, MarkdownNostrEntity, MessageBody } from "../../../backend/backend";
import { graphemePrefix, textRun } from "./sanitize";
import { renderableSeconds, spokenTimestamp, staticTimestampText, type TimestampContext, timestampText } from "./timestamps";

export type { MarkdownNostrEntity } from "../../../backend/backend";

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
  link?: LinkTarget;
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

const maxTrackedMoments = 16;
const ellipsis = "…";

const textOf = (runs: Run[]) => runs.map(({ text }) => text).join("");

/** The body with what the page writes itself. */
export function buildMarkdown(body: MessageBody, context: BuildContext): BuiltMarkdown {
  const { truncated } = body;
  if (body.blocks.length === 0) return { blocks: null, truncated, relativeSeconds: [], hasMoments: false };
  const writer = new Writer(body.links, context);
  const blocks = writer.blocks(body.blocks);
  return { blocks, truncated, relativeSeconds: writer.moments, hasMoments: writer.hasMoments };
}

class Writer {
  moments: number[] = [];
  hasMoments = false;

  constructor(
    private readonly links: readonly LinkTarget[],
    private readonly context: BuildContext,
  ) {}

  blocks(source: readonly BodyBlock[]): Block[] {
    return source.map((block): Block => {
      switch (block.type) {
        case "paragraph":
          return { type: "paragraph", runs: block.runs.map((run) => this.run(run)) };
        case "heading":
          return { type: "heading", level: block.level <= 1 ? 1 : block.level === 2 ? 2 : 3, runs: block.runs.map((run) => this.run(run)) };
        case "quote":
          return { type: "quote", blocks: this.blocks(block.blocks) };
        case "list":
          return { type: "list", tight: block.tight, items: block.items.map(({ marker, blocks }) => ({ marker, blocks: this.blocks(blocks) })) };
        default:
          return block;
      }
    });
  }

  private run(run: BodyRun): Run {
    const link = run.link === null ? undefined : this.links[run.link];
    const look: Omit<Run, "text"> = {
      ...(run.bold && { bold: true }),
      ...(run.italic && { italic: true }),
      ...(run.strike && { strike: true }),
      ...(run.mono && { mono: true }),
      ...(run.shaded && { shaded: true }),
      ...(link && { link }),
      ...(run.imageLink && { imageLink: true }),
    };
    const { part } = run;
    switch (part.type) {
      case "text":
        return { text: run.text, ...look };
      case "imageLabel":
        return { text: this.context.imageLabel, ...look };
      case "mention": {
        const name = this.context.mentionName(part.entity);
        // No name: the beginning and end of the key, as the core wrote them.
        if (name === null) return { text: run.text, ...look, mono: true };
        const mention = part.at && isProfile(part.entity);
        return { text: (part.at ? "@" : "") + textRun(name), ...look, ...(mention ? { mention } : part.at ? { bold: true } : {}) };
      }
      case "moment":
        return this.moment(part.unixSeconds, part.style, look);
    }
  }

  private moment(unixSeconds: string, style: Parameters<typeof timestampText>[1], look: Omit<Run, "text">): Run {
    const { context } = this;
    if (context.staticTimestamps) return { text: staticTimestampText(unixSeconds, style, context), ...look };
    const text = timestampText(unixSeconds, style, context);
    const seconds = renderableSeconds(unixSeconds);
    if (seconds === null) return { text, ...look };
    this.hasMoments = true;
    if (style === "relative") this.track(seconds);
    return { text, ...look, shaded: true, moment: spokenTimestamp(unixSeconds, context) };
  }

  /** Of too many, those nearest to now, which change first. */
  private track(seconds: number) {
    if (this.moments.includes(seconds)) return;
    const now = this.context.now / 1000;
    this.moments = [...this.moments, seconds]
      .sort((a, b) => Math.abs(a - now) - Math.abs(b - now))
      .slice(0, maxTrackedMoments);
  }
}

const isProfile = ({ hrp }: MarkdownNostrEntity) => hrp === "npub" || hrp === "nprofile";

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
