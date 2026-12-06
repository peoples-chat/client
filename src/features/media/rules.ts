// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageMediaAttachment.swift (MediaAttachmentKind,
// MediaAttachmentPolicy, MessageMediaAttachment: displayItems, inlineRows, isTranscriptGalleryMedia) and MessageBubble.swift
// (MessageMediaGridPresentation, MessageVisualMediaBubblePresentation, MessageDocumentAttachmentView.fileDetail,
// MessageMediaFullscreenGalleryPresentation, TranscriptMediaSelection)
// What an attachment is, and how large it is drawn, without a screen.
import type { AttachmentLocalTarget, MediaAttachmentOutcome, MediaAttachmentReference, TimelineMessageRecord } from "../../backend/backend";
import type { AttachmentDemand } from "../../backend/attachments";
import { singleLine } from "../chats/text";
import { timestampOf } from "../conversation/timeline/days";

export type MediaKind = "image" | "video" | "audio" | "document" | "unsupported";

const documentTypes = new Set([
  "application/json",
  "application/msword",
  "application/pdf",
  "application/rtf",
  "application/vnd.ms-excel",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/x-yaml",
  "application/x-zip-compressed",
  "application/xml",
  "application/yaml",
  "application/zip",
  "text/csv",
  "text/html",
  "text/json",
  "text/markdown",
  "text/plain",
  "text/rtf",
  "text/vcard",
  "text/x-markdown",
  "text/x-yaml",
  "text/xml",
  "text/yaml",
]);

export const documentExtensions = new Set(
  "csv doc docx htm html json markdown md pdf ppt pptx rtf txt vcf xls xlsx xml yaml yml zip".split(" "),
);

const extensions: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/heic": "heic",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "audio/aac": "m4a",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "application/pdf": "pdf",
  "application/json": "json",
  "text/json": "json",
  "application/rtf": "rtf",
  "text/rtf": "rtf",
  "text/csv": "csv",
  "text/plain": "txt",
  "text/vcard": "vcf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "text/markdown": "md",
  "text/x-markdown": "md",
  "application/yaml": "yaml",
  "application/x-yaml": "yaml",
  "text/yaml": "yaml",
  "text/x-yaml": "yaml",
  "application/xml": "xml",
  "text/xml": "xml",
  "application/zip": "zip",
  "application/x-zip-compressed": "zip",
  "text/html": "html",
};

export function canonicalMediaType(mediaType: string): string {
  const canonical = (mediaType.split(";")[0] ?? "").trim().toLowerCase();
  return canonical === "image/jpg" ? "image/jpeg" : canonical;
}

export function safeExtension(fileName: string): string | null {
  const name = fileName.trim();
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  return /^[0-9a-z]{1,12}$/.test(extension) ? extension : null;
}

export const fileExtension = (mediaType: string, fileName: string) =>
  safeExtension(fileName) ?? extensions[canonicalMediaType(mediaType)] ?? "bin";

/** SVG is no picture here: it is a document that can have scripts. */
export function kindOf(mediaType: string, fileName: string): MediaKind {
  const canonical = canonicalMediaType(mediaType);
  if (canonical.startsWith("image/") && canonical !== "image/svg+xml") return "image";
  if (canonical.startsWith("video/")) return "video";
  if (canonical.startsWith("audio/")) return "audio";
  if (documentTypes.has(canonical)) return "document";
  const extension = safeExtension(fileName);
  return extension !== null && documentExtensions.has(extension) ? "document" : "unsupported";
}

/** A picture larger than this is not put in memory. */
export const imageByteLimit = 50 * 1024 * 1024;

export interface MediaItem {
  /** The same in the timeline and in the history, and another when something else takes its place. */
  id: string;
  messageIdHex: string;
  sender: string;
  /** Seconds. */
  at: number;
  /** The message's own time, in seconds, as MDK sorts and finds it. */
  timelineAt: number;
  reference: MediaAttachmentReference;
  /** Null until the message is delivered. */
  target: AttachmentLocalTarget | null;
  /** Null: the name has nothing that can be shown. */
  name: string | null;
  kind: MediaKind;
  isGif: boolean;
}

export type MediaSlot =
  | { type: "item"; item: MediaItem }
  | { type: "rejected"; id: string; unsupportedFormat: boolean };

type Owner = Pick<TimelineMessageRecord, "messageIdHex" | "sourceMessageIdHex" | "sender" | "timelineAt" | "receivedAt">;

export function slotOf(owner: Owner, outcome: MediaAttachmentOutcome): MediaSlot {
  const { messageIdHex, sourceMessageIdHex, sender } = owner;
  const { attachmentIndex } = outcome;
  if (outcome.type === "rejected") {
    return {
      type: "rejected",
      id: `${messageIdHex}:rejected:${attachmentIndex}`,
      unsupportedFormat: outcome.rejection.kind === "unsupportedFormat",
    };
  }
  const { reference } = outcome;
  return {
    type: "item",
    item: {
      id: [messageIdHex, reference.plaintextSha256, reference.sourceEpoch, attachmentIndex].join(":"),
      messageIdHex,
      sender,
      at: timestampOf(owner),
      timelineAt: owner.timelineAt,
      reference,
      target: messageIdHex && sourceMessageIdHex ? { messageIdHex, sourceMessageIdHex, attachmentIndex } : null,
      name: singleLine(reference.fileName, 255),
      kind: kindOf(reference.mediaType, reference.fileName),
      isGif: canonicalMediaType(reference.mediaType) === "image/gif",
    },
  };
}

export const slotsOf = (row: TimelineMessageRecord): MediaSlot[] => row.media.map((outcome) => slotOf(row, outcome));

/** A GIF plays where it is. */
export const isGalleryItem = ({ kind, isGif }: MediaItem) => !isGif && (kind === "image" || kind === "video");

// How large

export interface Size {
  width: number;
  height: number;
}

/** "640x480", as the sender says. */
function dimensions(dim: string | null): Size | null {
  const parts = (dim ?? "").toLowerCase().split("x");
  const [width = NaN, height = NaN] = parts.map((part) => (part.trim() === "" ? NaN : Number(part)));
  const fine = parts.length === 2 && Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
  return fine ? { width, height } : null;
}

/** One picture or film: its own shape within a square of `extent`, a square when it is not known. */
export function displaySize(extent: number, dim: string | null): Size {
  const said = dimensions(dim);
  if (!said) return { width: extent, height: extent };
  const ratio = Math.min(1 / 0.35, Math.max(0.35, said.width / said.height));
  const minimum = Math.min(192, extent);
  let width = Math.max(minimum, Math.min(extent, extent * ratio));
  let height = Math.min(extent, extent / ratio);
  const short = Math.min(width, height);
  if (short > minimum && short > Math.min(said.width, said.height)) {
    width *= minimum / short;
    height *= minimum / short;
  }
  return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
}

export interface Frame extends Size {
  x: number;
  y: number;
}

const maxTiles = 5;
const gridWidth = 256;
const square = (x: number, y: number, width: number): Frame => ({ x, y, width, height: width });

const grids: { height: number; frames: Frame[] }[] = [
  { height: 256, frames: [square(0, 0, 256)] },
  { height: 127, frames: [square(0, 0, 127), square(129, 0, 127)] },
  { height: 170, frames: [square(0, 0, 170), square(172, 0, 84), square(172, 86, 84)] },
  { height: 256, frames: [square(0, 0, 127), square(129, 0, 127), square(0, 129, 127), square(129, 129, 127)] },
  {
    height: 213,
    frames: [square(0, 0, 127), square(129, 0, 127), square(0, 129, 84), square(86, 129, 84), square(172, 129, 84)],
  },
];

export interface Grid extends Size {
  frames: Frame[];
  /** How many are not shown; the last tile says it. */
  hidden: number;
}

export function gridOf(count: number, width: number): Grid {
  const grid = grids[Math.min(count, maxTiles) - 1];
  if (!grid) return { width: 0, height: 0, frames: [], hidden: 0 };
  const scale = width / gridWidth;
  return {
    width,
    height: grid.height * scale,
    frames: grid.frames.map(({ x, y, width: w, height: h }) => ({ x: x * scale, y: y * scale, width: w * scale, height: h * scale })),
    hidden: Math.max(0, count - maxTiles),
  };
}

/** The three small tiles have no room for a film's length. */
export const showsDuration = (count: number, index: number) => !(count >= maxTiles && index >= 2);

// What is said

/** "1:05", or "1:00:05". Null when it is not known. */
export function durationLabel(seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return null;
  const whole = Math.round(seconds);
  const pad = (value: number) => String(value).padStart(2, "0");
  const [hours, minutes] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60];
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(whole % 60)}` : `${minutes}:${pad(whole % 60)}`;
}

/** As Apple's file sizes, which count in thousands. */
export function byteLabel(bytes: number, locale: string): string {
  const units = ["byte", "kilobyte", "megabyte", "gigabyte"] as const;
  let [value, at] = [bytes, 0];
  while (value >= 1000 && at < units.length - 1) {
    value /= 1000;
    at += 1;
  }
  const maximumFractionDigits = at < 2 ? 0 : 1;
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: units[at],
    unitDisplay: at === 0 ? "long" : "short",
    maximumFractionDigits,
  }).format(value);
}

/** "PDF • 48 kB" */
export function fileDetail({ reference }: MediaItem, bytes: number | null, locale: string): string {
  const type = fileExtension(reference.mediaType, reference.fileName).toUpperCase();
  return bytes === null ? type : `${type} • ${byteLabel(bytes, locale)}`;
}

/** What the viewer asks for: what was pressed is wanted, what one pages to is only looked at. */
export const pageDemand = (id: string, openingId: string, hasPaged: boolean): AttachmentDemand =>
  !hasPaged && id === openingId ? "explicit" : "automatic";
