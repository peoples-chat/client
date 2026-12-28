// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. Keeps the uncropped photo and last crop locally on this device so clicking the own avatar lets the
// user zoom back out or re-frame without picking the file again.
import type { Crop } from "./cropper";

export interface SavedOriginal {
  blob: Blob;
  crop: Crop;
  /** The published avatar address once uploaded; null before it is published. */
  src: string | null;
  /** Waiting for the newly uploaded picture's address to arrive in `published.src`. */
  pending: boolean;
}

const dbName = "peoples-chat-originals";
const storeName = "avatars";
const memory = new Map<string, SavedOriginal>();
let opened: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (opened) return opened;
  opened = new Promise((resolve) => {
    try {
      const request = indexedDB.open(dbName, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(storeName)) request.result.createObjectStore(storeName);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opened;
}

function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  return openDb().then(
    (db) =>
      new Promise((resolve) => {
        if (!db) return resolve(null);
        try {
          const request = action(db.transaction(storeName, mode).objectStore(storeName));
          request.onsuccess = () => resolve(request.result ?? null);
          request.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      }),
  );
}

export async function saveOriginal(key: string, entry: SavedOriginal): Promise<void> {
  memory.set(key, entry);
  await run("readwrite", (store) => store.put(entry, key));
}

export async function loadOriginal(key: string): Promise<SavedOriginal | null> {
  const cached = memory.get(key);
  if (cached) return cached;
  const stored = await run<SavedOriginal | undefined>("readonly", (store) => store.get(key));
  if (stored?.blob && stored.crop) {
    memory.set(key, stored);
    return stored;
  }
  return null;
}

/** Records the published address once an upload finishes, so a picture changed on another device is not mistaken for this one. */
export async function stampOriginalSrc(key: string, src: string): Promise<void> {
  const existing = await loadOriginal(key);
  if (!existing || !existing.pending || existing.src === src) return;
  await saveOriginal(key, { ...existing, src, pending: false });
}

export async function clearOriginal(key: string): Promise<void> {
  memory.delete(key);
  await run("readwrite", (store) => store.delete(key));
}

/**
 * Every kept original, of each account and group. A group's entry is keyed by the group alone and cannot be told apart by
 * account, so when an account leaves the device all of them go: nothing the user cropped away stays behind it.
 */
export async function clearOriginals(): Promise<void> {
  memory.clear();
  await run("readwrite", (store) => store.clear());
}

/** For unit tests, where accounts share ids across runs. */
export function forgetOriginals(): void {
  memory.clear();
}
