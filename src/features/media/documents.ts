// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageDocumentPreview.swift (DocumentPreviewFormat,
// SharedContactPreview, MessageDocumentPreview.parse). Not PDF: the web view has no reader for it that the app may use.
// Which files are read in the app, and what is in them.
import { singleLine } from "../chats/text";
import { textRun } from "../conversation/messages/sanitize";
import { canonicalMediaType, documentExtensions, type MediaItem, safeExtension } from "./rules";

export type DocumentFormat = "text" | "contact";

/** A longer one is not read here. */
export const documentLimits: Record<DocumentFormat, number> = { text: 64 * 1024, contact: 256 * 1024 };

export function documentFormat({ reference: { mediaType, fileName } }: Pick<MediaItem, "reference">): DocumentFormat | null {
  let type = canonicalMediaType(mediaType);
  const extension = safeExtension(fileName);
  if ((type === "" || type === "application/octet-stream") && extension && documentExtensions.has(extension)) {
    if (extension === "txt") type = "text/plain";
    if (extension === "vcf") type = "text/vcard";
  }
  if (type === "text/plain") return "text";
  return type === "text/vcard" || type === "text/x-vcard" ? "contact" : null;
}

export interface Contact {
  name: string | null;
  emails: string[];
  phones: string[];
}

export type DocumentContent = { format: "text"; text: string } | { format: "contact"; contact: Contact };

/** Null: it is not what it says it is, or there is nothing in it. */
export function parseDocument(bytes: Uint8Array, format: DocumentFormat): DocumentContent | null {
  if (bytes.length > documentLimits[format]) return null;
  let decoded: string;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  if (format === "contact") {
    const contact = parseContact(decoded);
    return contact && { format, contact };
  }
  const text = textRun(decoded);
  return text === "" ? null : { format, text };
}

const unescaped = (value: string) =>
  value.replace(/\\(.)/g, (_, letter: string) => (letter === "n" || letter === "N" ? " " : letter));

/** One person. */
function parseContact(text: string): Contact | null {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n");
  const cards = lines.filter((line) => /^BEGIN:VCARD\s*$/i.test(line)).length;
  if (cards !== 1 || !lines.some((line) => /^END:VCARD\s*$/i.test(line))) return null;
  const values = (property: string, max: number) =>
    lines.flatMap((line) => {
      const colon = line.indexOf(":");
      const name = line.slice(0, Math.max(0, colon)).split(";")[0]?.split(".").at(-1)?.toUpperCase();
      return name === property ? (singleLine(unescaped(line.slice(colon + 1)), max) ?? []) : [];
    });
  const [family, given] = (values("N", 256)[0] ?? "").split(";");
  const name =
    values("FN", 128)[0] ??
    singleLine([given, family].filter(Boolean).join(" "), 128) ??
    singleLine(values("ORG", 256)[0]?.split(";")[0], 128);
  const contact = { name, emails: values("EMAIL", 320), phones: values("TEL", 64) };
  return contact.name !== null || contact.emails.length > 0 || contact.phones.length > 0 ? contact : null;
}
