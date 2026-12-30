// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageDocumentPreview.swift (DocumentPreviewFormat).
// Not PDF: the web view has no reader for it that the app may use.
// Which files are read in the app. What is in one, the core reads: core/crates/domain/src/media/read/document.rs.
import type { DocumentFormat } from "../../backend/backend";
import { canonicalMediaType, documentExtensions, type MediaItem, safeExtension } from "./rules";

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
