// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/MarmotClient+Attachments.swift,
// whitenoise-ios/whitenoise-ios/Group/GroupSharedMediaSection.swift (paging past emoji) and
// whitenoise-mac/whitenoise-mac/Features/Attachments/AttachmentViewModel.swift (needsRearmToDownload)
// What screens do with attachments: asking for one and waiting for it, which the core does (media/read/acquire.rs), its
// address, and finding it in the history.
import type { AttachmentDemand, AttachmentEntry, AttachmentLocalTarget, Backend } from "./backend";
import { unwrap } from "./call";

const HISTORY_LIMIT = 100;
const MAX_FILTERED_PAGE_HOPS = 20;
const FIND_DEADLINE_MS = 30_000;

/**
 * Why an attachment is not shown, as the core says it (media/read/acquire.rs):
 * - `previewLimitExceeded`: it is kept here, and larger than the preview shows.
 * - `stale`: it, or the list it is in, changed meanwhile. Start again.
 * - `storageBlocked`: the device has no room. A retry readmits it.
 * - `noKey`: this device has no key for it (sent before it joined, and no key came with the history). Never downloaded.
 * - `failed`: the download failed, or gave up, for the network or the server. A retry may help.
 */
export type AttachmentReadCode = "previewLimitExceeded" | "stale" | "tooLarge" | "unavailable" | "storageBlocked" | "noKey" | "failed";

export class AttachmentReadError extends Error {
  constructor(
    readonly code: AttachmentReadCode,
    readonly byteCount: number | null = null,
  ) {
    super(code);
    this.name = "AttachmentReadError";
  }
}

export type { AttachmentDemand };

/** A tap on an attachment that shows its failure is the retry. */
export const tapDemand = (afterFailure: boolean): AttachmentDemand => (afterFailure ? "retry" : "explicit");

/** Only a load the user asked for shows the retry when it fails. */
export const failureOffersRetry = (demand: AttachmentDemand): boolean => demand !== "automatic";

/** A chat's attachment. */
export interface AttachmentPlace {
  scopeId: string;
  groupIdHex: string;
  target: AttachmentLocalTarget;
}

/** Something for an `<img>`, `<video>` or `<audio>`. */
export interface AttachmentSource {
  url: string;
  /** What is kept here, as the core names it. */
  reference: string;
  byteCount: number;
  /** It was kept here before it was asked for. */
  wasLocal: boolean;
}

/** Stops waiting when `signal` aborts; what the core does goes on. */
export function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/** The core's answer: its address, or why there is none. Null when it is not kept here and was not asked for. */
async function acquired(
  backend: Backend,
  place: AttachmentPlace,
  mediaType: string,
  demand: AttachmentDemand | null,
  previewByteLimit: number | null,
  signal?: AbortSignal,
): Promise<AttachmentSource | null> {
  const { scopeId, groupIdHex, target } = place;
  const answer = await untilAborted(
    unwrap(backend.commands.acquireAttachment(scopeId, groupIdHex, target, demand, previewByteLimit)),
    signal,
  );
  switch (answer.type) {
    case "kept": {
      const { reference, byteCount, wasLocal } = answer;
      const url = backend.attachmentUrl(scopeId, groupIdHex, target, reference, mediaType);
      return { url, reference, byteCount, wasLocal };
    }
    case "notKept":
      return null;
    case "previewLimitExceeded":
    case "tooLarge":
      throw new AttachmentReadError(answer.type, answer.byteCount);
    default:
      throw new AttachmentReadError(answer.type);
  }
}

/** An attachment that is kept here, or null. */
export const keptAttachment = (backend: Backend, place: AttachmentPlace, mediaType: string, previewByteLimit: number | null = null) =>
  acquired(backend, place, mediaType, null, previewByteLimit);

/** An attachment, downloaded first if it is not kept here. Stopping to wait stops no download. */
export async function acquireAttachment(
  backend: Backend,
  place: AttachmentPlace,
  mediaType: string,
  demand: AttachmentDemand,
  { previewByteLimit = null, signal }: { previewByteLimit?: number | null; signal?: AbortSignal } = {},
): Promise<AttachmentSource> {
  const source = await acquired(backend, place, mediaType, demand, previewByteLimit, signal);
  if (!source) throw new AttachmentReadError("stale");
  return source;
}

/** The bytes at an attachment's address, `limit` at most. For what is read before it is shown; pictures take the address. */
export async function attachmentBytes(url: string, limit: number, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  let response: Response;
  try {
    response = await fetch(url, { signal });
  } catch (error) {
    signal?.throwIfAborted();
    throw error instanceof AttachmentReadError ? error : new AttachmentReadError("stale");
  }
  if (!response.ok) throw new AttachmentReadError("stale");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > limit) throw new AttachmentReadError("previewLimitExceeded", bytes.length);
  return bytes;
}

/** Without the pictures of custom emoji, which belong in their messages. */
export const galleryEntries = (entries: AttachmentEntry[]): AttachmentEntry[] =>
  entries.filter((entry) => entry.role === "shared");

/**
 * The first page that has something for a gallery, past pages that hold only custom emoji. Its `version` is the first
 * page's: ask with that what changed.
 */
export async function attachmentPreview(backend: Backend, scopeId: string, groupIdHex: string, signal?: AbortSignal) {
  const first = await page(backend, scopeId, groupIdHex, null);
  let last = first;
  for (let hops = 0; hops < MAX_FILTERED_PAGE_HOPS; hops += 1) {
    if (galleryEntries(last.entries).length > 0 || last.nextCursor === null) break;
    signal?.throwIfAborted();
    last = await page(backend, scopeId, groupIdHex, last.nextCursor);
  }
  return { ...last, version: first.version };
}

/**
 * The place of an attachment of which only the message and the index are known, as in the quote of an answer. Null when the
 * chat has no such attachment.
 */
export async function findAttachment(
  backend: Backend,
  scopeId: string,
  groupIdHex: string,
  messageIdHex: string,
  attachmentIndex: number,
  signal?: AbortSignal,
): Promise<AttachmentLocalTarget | null> {
  const deadline = Date.now() + FIND_DEADLINE_MS;
  let cursor: string | null = null;
  for (;;) {
    signal?.throwIfAborted();
    if (Date.now() >= deadline) throw new AttachmentReadError("unavailable");
    const read: HistoryPage = await page(backend, scopeId, groupIdHex, cursor);
    const entry = read.entries.find(
      ({ messageIdHex: id, attachment }) =>
        id === messageIdHex && attachment.type === "accepted" && attachment.attachmentIndex === attachmentIndex,
    );
    if (entry) return { messageIdHex, sourceMessageIdHex: entry.sourceMessageIdHex, attachmentIndex };
    if (read.nextCursor === null) return null;
    cursor = read.nextCursor;
  }
}

interface HistoryPage {
  entries: AttachmentEntry[];
  version: string;
  nextCursor: string | null;
  hasMore: boolean;
}

async function page(backend: Backend, scopeId: string, groupIdHex: string, cursor: string | null): Promise<HistoryPage> {
  const read = await unwrap(backend.commands.attachmentHistoryPage(scopeId, groupIdHex, HISTORY_LIMIT, cursor));
  if (read.type !== "page") throw new AttachmentReadError("stale");
  return read;
}

/** Tells the back end whether there is a connection, now and when that changes. Nothing downloads automatically before. */
export function reportConnectivity(backend: Backend): () => void {
  const report = () => {
    // The only failure is a back end that is gone.
    backend.commands.setMediaConnectivity(navigator.onLine).catch(() => {});
  };
  report();
  window.addEventListener("online", report);
  window.addEventListener("offline", report);
  return () => {
    window.removeEventListener("online", report);
    window.removeEventListener("offline", report);
  };
}
