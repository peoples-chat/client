// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/share/ShareRouting.kt and
// ImportedShareShelf.kt (what was shared waits for the chat it was meant for, which takes it into its composer)
// What another app shared, handed over to the chat the user chose, until its composer takes it.
import type { Backend, IncomingShare } from "../../backend/backend";
import { type PickedFile, releasePicked } from "./pickMedia";

export interface HandedOver {
  text: string | null;
  files: PickedFile[];
}

export const asPicked = (share: IncomingShare): HandedOver => ({
  text: share.text,
  files: share.files.map(({ path, fileName, mediaType, byteCount }) => ({
    picked: true,
    path,
    name: fileName,
    type: mediaType,
    size: byteCount,
  })),
});

const waiting = new WeakMap<Backend, Map<string, HandedOver>>();

/** For the chat `groupIdHex`. One that still waits there is replaced, and its copies are deleted. */
export function handOver(backend: Backend, groupIdHex: string, share: HandedOver) {
  let chats = waiting.get(backend);
  if (!chats) {
    chats = new Map();
    waiting.set(backend, chats);
  }
  const older = chats.get(groupIdHex);
  for (const file of older?.files ?? []) releasePicked(backend, file);
  chats.set(groupIdHex, share);
}

/** What waits for the chat, once. */
export function takeHandedOver(backend: Backend, groupIdHex: string): HandedOver | null {
  const chats = waiting.get(backend);
  const share = chats?.get(groupIdHex) ?? null;
  chats?.delete(groupIdHex);
  return share;
}

/** Nobody wants it: its copies are deleted. */
export function dropShare(backend: Backend, share: HandedOver) {
  for (const file of share.files) releasePicked(backend, file);
}
