// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/SharedMediaLibraryPresentation.swift and
// whitenoise-ios/whitenoise-ios/Group/GroupSharedMediaSection.swift (GroupSharedMediaPresentation)
// What the shared media library shows: the attachments by kind, the pictures by month, and the links of the messages.
import type { AttachmentEntry, SharedLink } from "../../backend/backend";
import { galleryEntries } from "../../backend/attachments";
import type { Translate } from "../../i18n";
import { textRun } from "../conversation/messages/sanitize";

export const categories = ["media", "voice", "files", "links"] as const;
export type Category = (typeof categories)[number];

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

/** A link of a message, as the core found it (core/crates/domain/src/conversation/search/links.rs). */
export type LinkItem = SharedLink;
