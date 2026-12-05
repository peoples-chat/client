// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/SharedMediaLibraryPresentation.swift and
// whitenoise-ios/whitenoise-ios/Group/GroupSharedMediaSection.swift (GroupSharedMediaPresentation)
// What the shared media library shows: the attachments by kind, the pictures by month, and the links of the messages.
import type { AttachmentEntry, TimelineMessageRecord } from "../../backend/backend";
import { galleryEntries } from "../../backend/attachments";
import type { Translate } from "../../i18n";
import { textRun } from "../conversation/messages/sanitize";
import { CHAT_MESSAGE_KIND } from "./text";

export const categories = ["media", "voice", "files", "links"] as const;
export type Category = (typeof categories)[number];

/** Messages the link scan reads at most; it says so when it stops before the oldest. */
export const LINK_SCAN_MESSAGE_LIMIT = 2000;
export const MAX_LINK_LENGTH = 2048;
const LINK_DISPLAY_LENGTH = 120;
const MEDIA_TYPE_LENGTH = 100;

export interface SharedMediaItem {
  /** `messageId:attachmentIndex`. */
  id: string;
  entry: AttachmentEntry;
  /** Unix seconds; 0 when unknown. */
  timestamp: number;
  messageIdHex: string;
  fileName: string;
  mediaType: string;
}

/** Without the pictures of custom emoji, each attachment once. */
export function itemsOf(entries: AttachmentEntry[]): SharedMediaItem[] {
  return galleryEntries(entries).map((entry) => {
    const { attachment } = entry;
    const reference = attachment.type === "accepted" ? attachment.reference : null;
    return {
      id: `${entry.messageIdHex}:${attachment.attachmentIndex}`,
      entry,
      timestamp: entry.timelineAt,
      messageIdHex: entry.messageIdHex,
      fileName: reference?.fileName ?? "",
      mediaType: reference?.mediaType ?? "",
    };
  });
}

export const isVisual = ({ entry }: SharedMediaItem) => entry.category === "image" || entry.category === "video";
export const visualItems = (items: SharedMediaItem[]) => items.filter(isVisual);
export const voiceItems = (items: SharedMediaItem[]) => items.filter(({ entry }) => entry.category === "audio");
/** Everything else, rejected attachments too. */
export const fileItems = (items: SharedMediaItem[]) =>
  items.filter((item) => !isVisual(item) && item.entry.category !== "audio");

export interface MonthSection {
  id: string;
  title: string;
  items: SharedMediaItem[];
}

/** Months in a row, in the order MDK gave, also when a date goes back. One without a date is "Recent". */
export function monthSections(
  items: SharedMediaItem[],
  locale: string,
  t: Translate,
  timeZone?: string,
): MonthSection[] {
  const format = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone });
  const parts = new Intl.DateTimeFormat("en-US", { month: "numeric", year: "numeric", timeZone });
  const sections: MonthSection[] = [];
  let previous: string | null = null;
  for (const item of items) {
    let key = "undated";
    let title = t("search.recent");
    if (item.timestamp > 0) {
      const date = new Date(item.timestamp * 1000);
      key = parts.format(date);
      title = format.format(date);
    }
    const last = sections.at(-1);
    if (previous === key && last) last.items.push(item);
    else {
      sections.push({ id: `${key}:${item.id}`, title, items: [item] });
      previous = key;
    }
  }
  return sections;
}

/** One line, without what nobody sees, and bounded: a peer's text is never shown unbounded. */
export function compactSingleLine(raw: string, max: number): string | null {
  const line = textRun(raw).replace(/\s+/g, " ").trim();
  if (line === "") return null;
  const points = Array.from(line);
  return points.length > max ? `${points.slice(0, max - 1).join("")}…` : line;
}

/** Under a voice message or a file: its type, and how long ago. */
export function subtitleOf(item: SharedMediaItem, t: Translate, time: (timestamp: number) => string): string {
  const type = compactSingleLine(item.mediaType, MEDIA_TYPE_LENGTH) ?? t("search.attachment");
  return item.timestamp > 0 ? t("search.subtitle", { type, time: time(item.timestamp) }) : type;
}

// ---------------------------------------------------------------------------------------------------------------------
// Links

export interface LinkScanRecord {
  messageIdHex: string;
  kind: number;
  content: string;
  timelineAt: number;
}

export interface LinkItem {
  id: string;
  messageIdHex: string;
  url: string;
  display: string;
  timelineAt: number;
  /** An `xn--` host, which can look like another one. */
  internationalizedHost: boolean;
}

/** A deleted message has no links. */
export const linkScanRecord = (record: TimelineMessageRecord): LinkScanRecord => ({
  messageIdHex: record.messageIdHex,
  kind: record.kind,
  content: record.deleted ? "" : record.plaintext,
  timelineAt: record.timelineAt,
});

const trailingTrim = new Set([...").,;:!?]}\"'>"]);
const leadingTrim = /^[([{<"']+/;

/**
 * A word cleaned into a link, or null: wrapping punctuation goes, and a scheme in the middle of a word, such as in
 * `[x](https://…)`, starts it. Only http and https, with a host, and not longer than 2048 characters.
 */
export function normalizedLink(raw: string): string | null {
  if (raw.length > MAX_LINK_LENGTH) return null;
  let value = raw.replace(leadingTrim, "");
  const scheme = /https?:\/\//i.exec(value);
  if (scheme && scheme.index > 0) value = value.slice(scheme.index);
  while (value.length > 0 && trailingTrim.has(value.at(-1) ?? "")) value = value.slice(0, -1);
  if (value.length > MAX_LINK_LENGTH) return null;
  const lowered = value.toLowerCase();
  if (!lowered.startsWith("http://") && !lowered.startsWith("https://")) return null;
  try {
    if (new URL(value).hostname === "") return null;
  } catch {
    return null;
  }
  return value;
}

/** The http(s) links of chat messages, in the order given (newest first), each once per message. */
export function linkItems(records: LinkScanRecord[]): LinkItem[] {
  const links: LinkItem[] = [];
  const seen = new Set<string>();
  for (const record of records) {
    if (record.kind !== CHAT_MESSAGE_KIND) continue;
    for (const word of record.content.split(/\s+/)) {
      const url = word ? normalizedLink(word) : null;
      if (url === null) continue;
      const id = `${record.messageIdHex}#${url.toLowerCase()}`;
      if (seen.has(id)) continue;
      seen.add(id);
      let host = "";
      try {
        host = new URL(url).hostname.toLowerCase();
      } catch {
        // normalizedLink parsed it.
      }
      links.push({
        id,
        messageIdHex: record.messageIdHex,
        url,
        display: compactSingleLine(url, LINK_DISPLAY_LENGTH) ?? url,
        timelineAt: record.timelineAt,
        internationalizedHost: host.includes("xn--"),
      });
    }
  }
  return links;
}
