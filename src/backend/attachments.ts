// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/MarmotClient+Attachments.swift,
// whitenoise-ios/whitenoise-ios/Group/GroupSharedMediaSection.swift (paging past emoji) and
// whitenoise-mac/whitenoise-mac/Features/Attachments/AttachmentViewModel.swift (needsRearmToDownload)
// What screens do with attachments: asking for one, waiting for it, its address, and finding it in the history.
import type {
  AttachmentEntry,
  AttachmentLocalAsset,
  AttachmentLocalTarget,
  AttachmentTransferState,
  AttachmentTransferStatus,
  Backend,
} from "./backend";
import { unwrap } from "./call";
import { followSubscription } from "./subscription";

/** More than this is never read. */
const MAX_BYTES = 512 * 1024 * 1024;
const HISTORY_LIMIT = 100;
const MAX_FILTERED_PAGE_HOPS = 20;
const FIND_DEADLINE_MS = 30_000;

/**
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

/**
 * Why an attachment that is not kept here is asked for.
 * - `automatic`: it is on the screen.
 * - `explicit`: an ordinary tap. It starts nothing again that failed, or was cancelled or removed.
 * - `retry`: the deliberate retry after a failure. It does.
 */
export type AttachmentDemand = "automatic" | "explicit" | "retry";

/** A tap on an attachment that shows its failure is the retry. */
export const tapDemand = (afterFailure: boolean): AttachmentDemand => (afterFailure ? "retry" : "explicit");

/** Only a load the user asked for shows the retry when it fails. */
export const failureOffersRetry = (demand: AttachmentDemand): boolean => demand !== "automatic";

const awaited: Record<AttachmentTransferState, boolean> = {
  queued: true,
  downloading: true,
  verifyingCiphertext: true,
  decrypting: true,
  verifyingPlaintext: true,
  ready: true,
  retryScheduled: true,
  unavailable: false,
  notRequested: false,
  paused: false,
  failed: false,
  policyBlocked: false,
  cancelled: false,
  removed: false,
  previouslyAcquiredUnavailable: false,
  completedUnretained: false,
  retryExhausted: false,
  storageBlocked: false,
  cleanedBySetting: false,
};

/** Whether a download in this state can still become ready by itself. */
export const canAwait = (state: AttachmentTransferState): boolean => awaited[state];

const ended: ReadonlySet<AttachmentTransferState> = new Set<AttachmentTransferState>([
  "failed",
  "cancelled",
  "removed",
  "cleanedBySetting",
  "retryExhausted",
  "policyBlocked",
  "previouslyAcquiredUnavailable",
  "completedUnretained",
]);

/** Whether only a retry downloads it. One without room is parked: a retry would throw away what it has. */
export const needsRetry = (state: AttachmentTransferState): boolean => ended.has(state);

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

/** Asks for an attachment. Whether waiting for it makes sense. Throws `noKey` when this device cannot open it, and `failed` when its download failed before. */
export async function recordDemand(backend: Backend, place: AttachmentPlace, demand: AttachmentDemand): Promise<boolean> {
  const { commands } = backend;
  const { scopeId, groupIdHex, target } = place;
  switch (demand) {
    case "automatic": {
      const { status } = await unwrap(commands.requestAutomaticAttachment(scopeId, groupIdHex, target));
      if (status.keyUnavailable) throw new AttachmentReadError("noKey");
      if (status.state === "failed" || status.state === "retryExhausted") throw new AttachmentReadError("failed");
      return canAwait(status.state);
    }
    case "explicit":
      return (await unwrap(commands.requestExplicitAttachment(scopeId, groupIdHex, target))) !== null;
    case "retry":
      return (await unwrap(commands.downloadAttachmentAgain(scopeId, groupIdHex, target))) !== null;
  }
}

/** Asks for an attachment and waits until its bytes are kept here. Stopping to wait stops no download. */
export async function fetchAttachment(
  backend: Backend,
  place: AttachmentPlace,
  demand: AttachmentDemand,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  if (!(await recordDemand(backend, place, demand))) throw new AttachmentReadError("unavailable");
  signal?.throwIfAborted();
  let stop = () => {};
  let abort = () => {};
  try {
    await new Promise<void>((resolve, reject) => {
      abort = () => reject(signal?.reason);
      signal?.addEventListener("abort", abort);
      const judge = ({ items: [item] }: { items: AttachmentTransferStatus[] }) => {
        if (item?.state === "ready") resolve();
        else if (item?.keyUnavailable) reject(new AttachmentReadError("noKey"));
        else if (item?.state === "storageBlocked") reject(new AttachmentReadError("storageBlocked"));
        else if (item?.state === "failed" || item?.state === "retryExhausted") reject(new AttachmentReadError("failed"));
        else if (!item || !canAwait(item.state)) reject(new AttachmentReadError("unavailable"));
      };
      stop = followSubscription(
        backend,
        (channel) => backend.commands.openAttachmentTransfers(place.scopeId, place.groupIdHex, [place.target], channel),
        {
          onSnapshot: judge,
          onUpdate: judge,
          onError: reject,
          onScopeClosed: () => reject(new AttachmentReadError("unavailable")),
        },
      );
    });
  } finally {
    signal?.removeEventListener("abort", abort);
    stop();
  }
}

async function keptAsset(backend: Backend, { scopeId, groupIdHex, target }: AttachmentPlace) {
  const [asset] = await unwrap(backend.commands.attachmentLocalAssets(scopeId, groupIdHex, [target]));
  return asset?.reference ? { ...asset, reference: asset.reference } : null;
}

function checkSize({ byteCount }: AttachmentLocalAsset, previewByteLimit: number | null) {
  if (byteCount > MAX_BYTES) throw new AttachmentReadError("tooLarge", byteCount);
  if (previewByteLimit !== null && byteCount > previewByteLimit) {
    throw new AttachmentReadError("previewLimitExceeded", byteCount);
  }
}

const addressOf = (backend: Backend, place: AttachmentPlace, reference: string, mediaType: string) =>
  backend.attachmentUrl(place.scopeId, place.groupIdHex, place.target, reference, mediaType);

/** An attachment that is kept here, or null. */
export async function keptAttachment(
  backend: Backend,
  place: AttachmentPlace,
  mediaType: string,
  previewByteLimit: number | null = null,
): Promise<AttachmentSource | null> {
  const asset = await keptAsset(backend, place);
  if (!asset) return null;
  checkSize(asset, previewByteLimit);
  const { reference, byteCount } = asset;
  return { url: addressOf(backend, place, reference, mediaType), reference, byteCount, wasLocal: true };
}

/** An attachment, downloaded first if it is not kept here. */
export async function acquireAttachment(
  backend: Backend,
  place: AttachmentPlace,
  mediaType: string,
  demand: AttachmentDemand,
  { previewByteLimit = null, signal }: { previewByteLimit?: number | null; signal?: AbortSignal } = {},
): Promise<AttachmentSource> {
  const kept = await keptAttachment(backend, place, mediaType, previewByteLimit);
  if (kept) return kept;
  await fetchAttachment(backend, place, demand, signal);
  const fetched = await keptAttachment(backend, place, mediaType, previewByteLimit);
  if (!fetched) throw new AttachmentReadError("stale");
  return { ...fetched, wasLocal: false };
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
