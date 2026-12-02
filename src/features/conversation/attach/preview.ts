// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/ComposerViews.swift (PendingMediaImagePreview: a picture's tile
// shows the picture, decoded off the main thread; until then, or when it cannot be, its kind's icon)
// The picture of a draft attachment's tile, read from MDK's draft a megabyte at a time.
import { useEffect, useState } from "react";
import type { Backend, SelectedMessageDraftAttachment } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { kindOf } from "../../media/rules";

/** What one read answers at most. */
export const previewChunk = 1024 * 1024;
/** A picture is at most 10 MiB once prepared; nothing larger is read for a tile. */
export const previewLimit = 10 * 1024 * 1024;

export async function readPreview(
  backend: Backend,
  scopeId: string,
  revision: string,
  attachment: Pick<SelectedMessageDraftAttachment, "id" | "mediaType" | "plaintextSize">,
): Promise<Blob | null> {
  if (attachment.plaintextSize > previewLimit) return null;
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  for (;;) {
    const base64 = await unwrap(backend.commands.readDraftAttachment(scopeId, revision, attachment.id, String(offset), previewChunk));
    if (base64 === null) return null;
    if (base64 === "") break;
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    parts.push(bytes);
    offset += bytes.length;
    if (offset > previewLimit) return null;
  }
  return new Blob(parts, { type: attachment.mediaType });
}

/** An address of the picture for as long as the tile is there; null for what is no picture, or until it is read. */
export function usePreview(
  backend: Backend,
  scopeId: string,
  revision: () => string | null,
  attachment: SelectedMessageDraftAttachment,
): string | null {
  const [url, setUrl] = useState<string | null>(null);
  const isImage = kindOf(attachment.mediaType, attachment.fileName) === "image";
  useEffect(() => {
    const known = revision();
    if (!isImage || known === null) return;
    let current = true;
    let made: string | null = null;
    readPreview(backend, scopeId, known, attachment).then(
      (blob) => {
        if (!current || blob === null) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      },
      () => undefined,
    );
    return () => {
      current = false;
      if (made) URL.revokeObjectURL(made);
    };
    // The bytes of an attachment never change; its id says which.
  }, [backend, scopeId, attachment.id, isImage]);
  return url;
}
