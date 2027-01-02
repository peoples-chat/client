// SPDX-License-Identifier: AGPL-3.0-only
// The bytes of a file the web view has, for the core's composer, which adds it to the draft and follows it
// (core/crates/domain/src/conversation/composer/attach.rs). Refusals have White Noise's sentences in
// src/i18n/attachmentRefusal.ts.
import type { DraftAttachmentRequest } from "./backend";

/** Bytes from the web view (a paste, a drop, a recording) as a source. */
export async function bytesSource(blob: Blob): Promise<DraftAttachmentRequest["source"]> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let start = 0; start < bytes.length; start += chunk) {
    binary += String.fromCharCode(...bytes.subarray(start, start + chunk));
  }
  return { type: "bytes", base64: btoa(binary) };
}
