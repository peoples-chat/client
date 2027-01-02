// SPDX-License-Identifier: AGPL-3.0-only
// What an attachment is, as the core tells it: core/crates/media/src/kinds.rs (MediaAttachmentKind::classify, file_extension)
// and core/crates/domain/src/media/read/document.rs (DocumentFormat::of).
import type { DocumentFormat, MediaAttachmentKind, MediaAttachmentOutcome, MediaAttachmentReference } from "../backend";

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

const documentExtensions = new Set(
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
export function kindOf(mediaType: string, fileName: string): MediaAttachmentKind {
  const canonical = canonicalMediaType(mediaType);
  if (canonical.startsWith("image/") && canonical !== "image/svg+xml") return "image";
  if (canonical.startsWith("video/")) return "video";
  if (canonical.startsWith("audio/")) return "audio";
  if (documentTypes.has(canonical)) return "document";
  const extension = safeExtension(fileName);
  return extension !== null && documentExtensions.has(extension) ? "document" : "unsupported";
}

/** As `DocumentFormat::of`. */
function documentFormatOf(mediaType: string, fileName: string): DocumentFormat | null {
  let type = canonicalMediaType(mediaType);
  const extension = safeExtension(fileName);
  if (type === "" || type === "application/octet-stream") {
    if (extension === "txt") type = "text/plain";
    if (extension === "vcf") type = "text/vcard";
  }
  if (type === "text/plain") return "text";
  return type === "text/vcard" || type === "text/x-vcard" ? "contact" : null;
}

/** What a reference says of its attachment beside its type and name: the core's `Nature`. */
export type Nature = Pick<MediaAttachmentReference, "kind" | "isGif" | "extension" | "documentFormat">;

/** A reference as the fake's tests and seeds write it, without what the core tells of it. */
export type BareReference = Omit<MediaAttachmentReference, keyof Nature> & Partial<Nature>;

export function natureOf(mediaType: string, fileName: string): Nature {
  return {
    kind: kindOf(mediaType, fileName),
    isGif: canonicalMediaType(mediaType) === "image/gif",
    extension: fileExtension(mediaType, fileName),
    documentFormat: documentFormatOf(mediaType, fileName),
  };
}

/** The reference with what the core tells of it. */
export const described = (reference: BareReference): MediaAttachmentReference => ({
  // A test may give only a part of one.
  ...natureOf(reference.mediaType ?? "", reference.fileName ?? ""),
  ...reference,
});

/** An attachment of a message as the fake's tests and seeds write it. */
export type BareOutcome =
  | Exclude<MediaAttachmentOutcome, { type: "accepted" }>
  | { type: "accepted"; attachmentIndex: number; reference: BareReference };

export const describedOutcome = (outcome: BareOutcome): MediaAttachmentOutcome =>
  outcome.type === "accepted" ? { ...outcome, reference: described(outcome.reference) } : outcome;
