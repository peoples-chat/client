// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. The file a profile's or a group's picture was cut from, with the cut, so that clicking the
// picture lets the user zoom back out or frame it again without choosing the file again. The core keeps them
// (core/crates/domain/src/chats/people/originals.rs) and removes them with an account; the page hands a file over and
// asks for it again.
//
// 0.1.16 kept them in the web view's IndexedDB. The first start after it hands those to the core and deletes each one
// the core answered for (docs/core-split/README.md, C9).
import type { Commands, OriginalPicture } from "./backend";

/** Where the picture lies under the crop circle (features/onboarding/cropper.ts). */
type Crop = { side: number; zoom: number; offset: { x: number; y: number } };

export interface SavedOriginal {
  blob: Blob;
  crop: Crop;
  /** The published picture's address once uploaded; null before it is published. */
  src: string | null;
  /** Waiting for the newly uploaded picture's address. */
  pending: boolean;
}

export type Originals = Pick<
  Commands,
  "keepOriginalPicture" | "originalPicture" | "originalPicturePublished" | "forgetOriginalPicture"
>;

async function base64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

function blobOf({ data, mediaType }: OriginalPicture): Blob {
  const text = atob(data);
  const bytes = new Uint8Array(text.length);
  for (let at = 0; at < text.length; at += 1) bytes[at] = text.charCodeAt(at);
  return new Blob([bytes], { type: mediaType });
}

const pictureOf = async ({ blob, crop, src, pending }: SavedOriginal): Promise<OriginalPicture> => ({
  data: await base64(blob),
  mediaType: blob.type,
  crop,
  src,
  pending,
});

/** One after another, as they were asked for: a picture's address never comes before its file is kept. */
let turn: Promise<unknown> = Promise.resolve();

/** After what 0.1.16 kept was handed over: that is the core's first. */
function inTurn<Answer>(commands: Originals, work: () => Promise<Answer>): Promise<Answer> {
  const done = turn.then(() => originalsHandedOver(commands)).then(work);
  turn = done.catch(() => {});
  return done;
}

/** `key` is the account's id, or `group:` and the group's. False when the core did not keep it. */
export function saveOriginal(commands: Originals, key: string, entry: SavedOriginal): Promise<boolean> {
  return inTurn(commands, async () => commands.keepOriginalPicture(key, await pictureOf(entry))).catch(() => false);
}

export async function loadOriginal(commands: Originals, key: string): Promise<SavedOriginal | null> {
  const kept = await inTurn(commands, () => commands.originalPicture(key)).catch(() => null);
  if (!kept) return null;
  const { side, zoom, offset } = kept.crop;
  // The core keeps only cuts whose numbers are numbers.
  if (side === null || zoom === null || offset.x === null || offset.y === null) return null;
  const crop = { side, zoom, offset: { x: offset.x, y: offset.y } };
  return { blob: blobOf(kept), crop, src: kept.src, pending: kept.pending };
}

/** The uploaded picture has its address: the kept file is that picture's, and not one another device published since. */
export async function stampOriginalSrc(commands: Originals, key: string, src: string): Promise<void> {
  await inTurn(commands, () => commands.originalPicturePublished(key, src)).catch(() => {});
}

export async function clearOriginal(commands: Originals, key: string): Promise<void> {
  await inTurn(commands, () => commands.forgetOriginalPicture(key)).catch(() => {});
}

const dbName = "peoples-chat-originals";
const storeName = "avatars";

const asked = <Answer>(request: IDBRequest<Answer>) =>
  new Promise<Answer | null>((resolve) => {
    request.onsuccess = () => resolve(request.result ?? null);
    request.onerror = () => resolve(null);
  });

/** 0.1.16's database, when there is one. One that is not there is not made. */
function oldDatabase(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(dbName);
      // Only a database that is new is upgraded: making it is given up, and the request fails.
      request.onupgradeneeded = () => request.transaction?.abort();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

let handing: { commands: Originals; done: Promise<void> } | null = null;

/**
 * What 0.1.16 kept in the web view is the core's: one page start hands it over once. An entry goes from the web view
 * when the core answered for it, kept or refused; one the core could not be asked about stays for the next start.
 * Never fails.
 */
export function originalsHandedOver(commands: Originals): Promise<void> {
  if (handing?.commands !== commands) handing = { commands, done: handOver(commands).catch(() => {}) };
  return handing.done;
}

async function handOver(commands: Originals) {
  if (typeof indexedDB === "undefined") return;
  const db = await oldDatabase();
  if (!db) return;
  let left = 0;
  try {
    if (db.objectStoreNames.contains(storeName)) {
      const store = (mode: IDBTransactionMode) => db.transaction(storeName, mode).objectStore(storeName);
      for (const key of (await asked(store("readonly").getAllKeys())) ?? []) {
        const entry = await asked<Partial<SavedOriginal> | undefined>(store("readonly").get(key));
        const { blob, crop } = entry ?? {};
        // One that cannot be read is nobody's to keep.
        const readable = typeof key === "string" && blob instanceof Blob && crop !== undefined;
        const answered =
          !readable ||
          (await commands
            .keepOriginalPicture(key, await pictureOf({ blob, crop, src: entry?.src ?? null, pending: entry?.pending ?? false }))
            .then(
              () => true,
              () => false,
            ));
        if (answered) await asked(store("readwrite").delete(key));
        else left += 1;
      }
    }
  } finally {
    db.close();
  }
  if (left === 0) indexedDB.deleteDatabase(dbName);
}
