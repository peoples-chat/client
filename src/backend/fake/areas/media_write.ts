// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of core/crates/domain/src/media/write/ (after whitenoise-ios/whitenoise-ios/Conversation/MediaFileUpload.swift
// and MessageMediaAttachment.swift) and of MDK v0.19.0: crates/marmot-app/src/runtime/draft_files.rs.
// The fake decodes nothing: a picture keeps its bytes, but is named and typed as the JPEG it would become.
import type {
  AttachmentRefusal,
  ChooseOutcome,
  ChooserKind,
  ChosenFile,
  CommandError,
  DraftAttachmentRequest,
  DraftAttachmentStaging,
  DraftAttachmentUpload,
  LocalSendAcceptance,
  MediaAttachmentReference,
  MediaUploadLimits,
  OpenCommandResult,
  OutgoingAttachment,
  OutgoingMedia,
  SelectedMessageDraftAttachment,
  SentDraftMedia,
  TransferProgress,
} from "../../backend";
import { FAKE_ATTACHMENT_BYTES } from "../attachments";
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import { described, kindOf, natureOf } from "../kinds";
import { ownSends } from "./messages";
import type { FakeOnTheWay } from "../outgoing";
import { bytes, parsedId, refused, runtimeError, scopedCommands } from "../scoped";

const MiB = 1024 * 1024;
const TAG = 16;

export const FAKE_UPLOAD_LIMITS: MediaUploadLimits = {
  maxAttachmentCount: 10,
  maxImageSourceBytes: 50 * MiB,
  maxImageAttachmentBytes: 10 * MiB,
  maxAttachmentBytes: 512 * MiB - TAG,
  maxVideoSendBytes: 100 * MiB,
  // The fake shrinks no video, as a computer other than a Mac (#1084).
  maxVideoSourceBytes: 100 * MiB,
  maxInlineBytes: 50 * MiB,
  maxBatchCiphertextBytes: 900 * MiB,
  aeadTagBytes: TAG,
};

/** How long each step of the fake's copies and uploads takes. Four steps make an upload, long enough to see progress. */
export const FAKE_TRANSFER_STEP_MS = 100;

const audio = ["audio/aac", "audio/mp4", "audio/mpeg", "audio/wav", "audio/x-m4a", "audio/x-wav"];
const video = ["video/mp4", "video/quicktime"];
const documents: Record<string, string> = {
  pdf: "application/pdf",
  txt: "text/plain",
  csv: "text/csv",
  json: "application/json",
  md: "text/markdown",
  zip: "application/zip",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};
const byExtension: Record<string, string> = {
  ...documents,
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  svg: "image/svg+xml",
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  mp4: "video/mp4",
  mov: "video/quicktime",
};

interface Transfer {
  processed: number;
  sizes: number[];
  phase: "copy" | "upload";
  cancelled: boolean;
}

interface Upload {
  groupIdHex: string;
  references: MediaAttachmentReference[];
}

const extensionOf = (name: string | null | undefined) => {
  const match = /[^./][^/]*\.([a-z0-9]{1,12})$/i.exec(name?.trim() ?? "");
  return match?.[1]?.toLowerCase();
};

/** As `sanitized_file_name`. */
function safeName(name: string | null | undefined, stem: string, extension: string): string {
  const base = (name ?? "").trim().split("/").filter(Boolean).at(-1) ?? "";
  const cleaned = base.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.\-_]+|[.\-_]+$/g, "");
  if (cleaned === "") return `${stem}.${extension}`;
  const capped = [...cleaned].slice(0, 120).join("");
  return capped.includes(".") ? capped : `${capped}.${extension}`;
}

/** As `waveform::from_levels`: the loudest level of each of 36 parts. */
export function fromLevels(levels: (number | null)[], count = 36): number[] {
  const bounded = levels.filter((level): level is number => Number.isFinite(level)).map((level) => Math.min(1, Math.max(0.05, level)));
  if (bounded.length <= count) return normalized(bounded, count);
  const peaks = Array.from({ length: count }, () => 0.08);
  bounded.forEach((level, index) => {
    const bucket = Math.min(count - 1, Math.floor((index * count) / bounded.length));
    peaks[bucket] = Math.max(peaks[bucket] ?? 0, level);
  });
  return normalized(peaks, count);
}

/** As `waveform::normalized`. */
function normalized(values: (number | null)[], count = 36): number[] {
  const bounded = values.filter((value): value is number => Number.isFinite(value)).map((value) => Math.min(1, Math.max(0.05, value)));
  if (bounded.length === 0) {
    return Array.from({ length: count }, (_, index) => 0.24 + Math.sin(((index % 9) / 8) * Math.PI) * 0.48);
  }
  if (bounded.length === count) return bounded;
  const size = bounded.length / count;
  return Array.from({ length: count }, (_, index) => {
    const start = Math.floor(index * size);
    const end = Math.max(start + 1, Math.min(bounded.length, Math.ceil((index + 1) * size)));
    const slice = bounded.slice(start, end);
    return Math.max(0.08, slice.reduce((sum, value) => sum + value, 0) / slice.length);
  });
}

type Prepared = Omit<SelectedMessageDraftAttachment, "id" | "fileBacked" | "kind">;

/** What the Rust side makes of a request, without decoding anything. */
function prepare(request: DraftAttachmentRequest, size: number, now: number): Prepared | AttachmentRefusal {
  const name = request.fileName ?? null;
  const given = request.mediaType?.split(";")[0]?.trim().toLowerCase() || undefined;
  const type = given ?? byExtension[extensionOf(name) ?? ""];
  const base = { dim: null, thumbhash: null, durationSeconds: null, waveformSamples: [] as number[] };
  const sound = () => ({
    durationSeconds: Number.isFinite(request.durationSeconds) ? (request.durationSeconds ?? null) : null,
    waveformSamples: normalized(request.waveformSamples ?? []),
  });
  if (request.voice) {
    const mediaType = given?.startsWith("audio/") ? given : "audio/mp4";
    const extension = mediaType === "audio/mp4" ? "m4a" : (mediaType.split("/")[1] ?? "bin");
    return { ...base, ...sound(), fileName: safeName(name, `voice-${now}`, extension), mediaType, plaintextSize: size };
  }
  if (type?.startsWith("image/") && type !== "image/svg+xml") {
    if (size > FAKE_UPLOAD_LIMITS.maxImageSourceBytes) return { reason: "attachmentTooLarge" };
    if (type === "image/gif") return { ...base, fileName: safeName(name, "animation", "gif"), mediaType: "image/gif", plaintextSize: size };
    const named = safeName(name, `photo-${now}`, "jpg");
    const fileName = /\.jpe?g$/i.test(named) ? named : `${named}.jpg`;
    return { ...base, fileName, mediaType: "image/jpeg", plaintextSize: size, dim: "1x1" };
  }
  const supported = type !== undefined && (audio.includes(type) || video.includes(type) || Object.values(documents).includes(type));
  if (!supported) return { reason: "unsupportedAttachment" };
  if (size > FAKE_UPLOAD_LIMITS.maxAttachmentBytes) return { reason: "attachmentTooLarge" };
  if (type.startsWith("video/") && size > FAKE_UPLOAD_LIMITS.maxVideoSendBytes) return { reason: "attachmentTooLarge" };
  const extension = extensionOf(name) ?? Object.entries(byExtension).find(([, known]) => known === type)?.[0] ?? "bin";
  const stem = type.startsWith("audio/") ? `audio-${now}` : `attachment-${now}`;
  return {
    ...base,
    ...(type.startsWith("audio/") ? sound() : {}),
    fileName: safeName(name, stem, extension),
    mediaType: type,
    plaintextSize: size,
  };
}

/** A file the fake open panel gives. */
export type FakeChosen = Omit<ChosenFile, "handle">;

/** The computer's open panel, as `chooseAttachmentFiles` opens it. */
export interface FakeFileDialog {
  /** What it gives for each entry of the menu, in order; none is a cancel. */
  gives: Record<ChooserKind, FakeChosen[]>;
  /** Chosen, but not readable. */
  unreadable: number;
  /** `failed`: the panel does not open. */
  answer: "chosen" | "failed";
  /** Each opening: the entry, and the name of its filter. */
  opened: { kind: ChooserKind; filterName: string }[];
  /** The handles given back unused. */
  released: string[];
}

export const fakeFileDialog = (changes: Partial<FakeFileDialog> = {}): FakeFileDialog => ({
  gives: {
    photosAndVideos: [
      { fileName: "Harbour.jpg", mediaType: "image/jpeg", byteCount: 2_400_000 },
      // More than the web view carries, less than a video may be (#1083).
      { fileName: "Ferry.mov", mediaType: "video/quicktime", byteCount: 80_000_000 },
    ],
    files: [{ fileName: "Plan.pdf", mediaType: "application/pdf", byteCount: 320_000 }],
  },
  unreadable: 0,
  answer: "chosen",
  opened: [],
  released: [],
  ...changes,
});

/** How the uploads of media messages on their way go (#1080): the failures to come, and whether they wait. */
export interface FakeOutgoingControl {
  failures: CommandError[];
  held: boolean;
  /** What waits while they are held. */
  waiting: (() => void)[];
  /** A chat's messages on their way, and how far each upload is, which its window lays over its rows (outgoing.ts). */
  onTheWay: (accountIdHex: string, groupIdHex: string) => FakeOnTheWay[];
  /** Told when a chat's messages on their way, or their uploads, changed. */
  changed: ((accountIdHex: string, groupIdHex: string) => void)[];
  /** MDK's rows that are tried again, and those delivered whose row does not say so yet (conversation/messages/retry.rs). */
  retried: Map<string, "sending" | "sent">;
  /** How many retries publish the message they try; while `held`, the attempts wait. */
  retries: { delivers: number; held: boolean; waiting: (() => void)[] };
}

/** A media message in the fake's outbox: its account, and the bytes kept of its attachments. */
interface FakeOutgoing {
  accountIdHex: string;
  message: OutgoingMedia;
  /** As binary text, by place; undefined for one whose bytes the fake never had. */
  bytes: (string | undefined)[];
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** The most characters of a text, as the core's `MAX_MESSAGE_LENGTH`. */
export const FAKE_MESSAGE_LENGTH = 8000;
const FAKE_ON_THE_WAY_MAXIMUM = 200;
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** Longer than a text may be, in characters as a reader counts them. */
const tooLong = (text: string) => text.length > FAKE_MESSAGE_LENGTH && [...segmenter.segment(text)].length > FAKE_MESSAGE_LENGTH;
const hex = (length: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(length)), (byte) => byte.toString(16).padStart(2, "0")).join("");

export const media_write = ((context: FakeContext) => {
  const { conversations } = context;
  const { inScope, inChat } = scopedCommands(context);
  const transfers = new Map<string, Transfer>();
  const uploads = new Map<string, Upload>();
  /** The bytes each attachment came with, as binary text, by its id. */
  const kept = new Map<string, string>();
  const sends = new Map<string, string>();
  let lastUpload = 0;
  /** What the open panel gave, by handle, until it is staged or given back. */
  const chosen = new Map<string, FakeChosen>();
  let lastChosen = 0;
  /** The media messages on their way, failed or just sent, in the order they were sent in (core/crates/domain/src/media/write/outbox.rs). */
  const outbox: FakeOutgoing[] = [];
  /** The end of each chat's line: what its next message waits for. */
  const lines = new Map<string, Promise<void>>();
  const { sendOwn } = ownSends(context);

  function told({ accountIdHex, message }: FakeOutgoing) {
    context.emit("outgoingMediaChanged", { accountIdHex, groupIdHex: message.groupIdHex, id: message.id });
    moved({ accountIdHex, message });
  }

  /** Its window reads it again, as the core's does while it is uploaded. */
  function moved({ accountIdHex, message }: Pick<FakeOutgoing, "accountIdHex" | "message">) {
    for (const listener of context.outgoing.changed) listener(accountIdHex, message.groupIdHex);
  }

  context.outgoing.onTheWay = (accountIdHex, groupIdHex) =>
    outbox
      .filter((item) => item.accountIdHex === accountIdHex && item.message.groupIdHex.toLowerCase() === groupIdHex.toLowerCase())
      .map(({ message }) => ({ media: message, progress: progressOf(message.id)?.fraction ?? null }));

  /** A text after the chat's messages before it, as `submitTaggedText` or `submitTaggedReply` sends it. */
  async function deliverText(item: FakeOutgoing) {
    const control = context.outgoing;
    if (control.held) await new Promise<void>((resolve) => control.waiting.push(resolve));
    const failure = control.failures.shift();
    const { accountIdHex, message } = item;
    const { text, clientToken, replyToMessageIdHex: replyTo, groupIdHex } = message;
    const answer = failure
      ? refused(failure)
      : sendOwn(accountIdHex, groupIdHex, { text, replyTo }, () => ({ text, tags: [], clientToken, replyTo }), clientToken);
    item.message = { ...message, state: answer.status === "ok" ? { type: "sent" } : { type: "failed", error: answer.error as CommandError } };
    told(item);
  }

  /** Uploads it after the chat's messages before it, then sends it as `submitMediaAttachments` does. */
  function deliver(item: FakeOutgoing) {
    const key = `${item.accountIdHex} ${item.message.groupIdHex}`;
    const send = async () => {
      const control = context.outgoing;
      if (item.message.attachments.length === 0) return deliverText(item);
      const sizes = item.message.attachments.map(({ plaintextSize }) => plaintextSize);
      const transfer = start(item.message.id, "upload", sizes);
      if (transfer) {
        try {
          // The first quarter, then a hold stops it where it is, as a slow upload would.
          const whole = 3 * Math.max(0, ...sizes.map((size) => size + TAG));
          const step = () => moved(item);
          await run(transfer, 1, whole / 4, step);
          if (control.held) await new Promise<void>((resolve) => control.waiting.push(resolve));
          await run(transfer, 4, whole, step);
        } finally {
          transfers.delete(item.message.id);
        }
      }
      const failure = control.failures.shift();
      if (failure) {
        item.message = { ...item.message, state: { type: "failed", error: failure } };
        told(item);
        return;
      }
      const { accountIdHex, message } = item;
      const messageIdHex = conversations.addOwn(accountIdHex, message.groupIdHex, {
        text: message.text,
        tags: [],
        clientToken: message.clientToken,
        replyTo: message.replyToMessageIdHex,
      });
      const media = message.attachments.map((attachment, attachmentIndex) => ({
        type: "accepted" as const,
        attachmentIndex,
        reference: described({
          locators: [],
          ciphertextSha256: hex(32),
          plaintextSha256: hex(32),
          nonceHex: hex(12),
          fileName: attachment.fileName,
          mediaType: attachment.mediaType,
          version: "v2",
          sourceEpoch: "1",
          sourceEpochIdentity: null,
          dim: attachment.dim,
          thumbhash: attachment.thumbhash,
        }),
      }));
      conversations.changeMessage(accountIdHex, message.groupIdHex, messageIdHex, { timeline: { media } });
      const publish = () => conversations.publish(accountIdHex, message.groupIdHex, messageIdHex);
      if (context.radio.internet()) setTimeout(publish, 0);
      else context.radio.sentOffline(accountIdHex, message.groupIdHex, messageIdHex, publish);
      item.message = { ...message, state: { type: "sent" } };
      told(item);
    };
    const next = (lines.get(key) ?? Promise.resolve()).then(send, send);
    lines.set(key, next);
  }

  const outgoingOf = (accountIdHex: string, id: string) =>
    outbox.find((item) => item.accountIdHex === accountIdHex && item.message.id === id);
  /** A chat takes so many messages on their way, as the core's outbox (`ON_THE_WAY_MAXIMUM`). */
  const full = (accountIdHex: string, groupIdHex: string) =>
    outbox.filter(
      ({ accountIdHex: account, message }) =>
        account === accountIdHex && message.groupIdHex === groupIdHex && message.state.type === "sending",
    ).length >= FAKE_ON_THE_WAY_MAXIMUM;

  /** The conversation whose draft has the revision now, or the conflict. */
  function current(accountIdHex: string, revision: string) {
    const groupIdHex = conversations.groupOfDraft(accountIdHex, revision);
    const known = groupIdHex === undefined ? undefined : conversations.of(accountIdHex, groupIdHex);
    if (groupIdHex === undefined || !known || known.draft.revision !== revision) return undefined;
    return { groupIdHex, known };
  }
  const conflict = fail({ code: "MessageDraftRevisionConflict" });

  function start(transferId: string, phase: Transfer["phase"], sizes: number[]): Transfer | undefined {
    if (transferId === "" || transfers.has(transferId)) return undefined;
    const transfer: Transfer = { processed: 0, sizes, phase, cancelled: false };
    transfers.set(transferId, transfer);
    return transfer;
  }

  /** Runs the steps of a transfer. False when it was cancelled. */
  async function run(transfer: Transfer, steps: number, total: number, onStep?: () => void): Promise<boolean> {
    for (let step = 1; step <= steps; step += 1) {
      await sleep(FAKE_TRANSFER_STEP_MS);
      if (transfer.cancelled) return false;
      transfer.processed = Math.max(transfer.processed, Math.round((total * step) / steps));
      onStep?.();
    }
    return !transfer.cancelled;
  }

  /** How far a copy or an upload is (`draftTransferProgress`). */
  function progressOf(transferId: string): TransferProgress | null {
    const transfer = transfers.get(transferId);
    if (!transfer) return null;
    const [only] = transfer.sizes;
    const one = transfer.sizes.length === 1 && only !== undefined && only > 0;
    const whole = transfer.phase === "copy" ? (only ?? 0) : 3 * ((only ?? 0) + TAG);
    const fraction = one ? Math.min(1, transfer.processed / whole) : null;
    return { processedBytes: transfer.processed, fraction };
  }

  return {
    mediaUploadLimits: async () => FAKE_UPLOAD_LIMITS,

    async chooseAttachmentFiles(kind: ChooserKind, filterName: string) {
      const dialog = context.fileDialog;
      if (!dialog) return ok<ChooseOutcome>({ type: "unsupported" });
      dialog.opened.push({ kind, filterName });
      if (dialog.answer === "failed") return ok<ChooseOutcome>({ type: "failed" });
      const files = (dialog.gives[kind] ?? []).map((file) => {
        lastChosen += 1;
        const handle = `chosen-${lastChosen}`;
        chosen.set(handle, file);
        return { ...file, handle };
      });
      return ok<ChooseOutcome>({ type: "chosen", files, failed: dialog.unreadable });
    },

    async releaseChosenFile(handle: string) {
      if (!chosen.delete(handle)) return false;
      context.fileDialog?.released.push(handle);
      return true;
    },

    async stageDraftAttachment(scopeId: string, revision: string, request: DraftAttachmentRequest, transferId: string) {
      const accountIdHex = context.subscriptions.accountOf(scopeId);
      const checked: OpenCommandResult<null> = inScope(scopeId, true, () => ok(null));
      if (checked.status === "error" || accountIdHex === undefined) return checked as OpenCommandResult<never>;
      if (!current(accountIdHex, revision)) return conflict;
      const refusedWith = (refusal: AttachmentRefusal): OpenCommandResult<DraftAttachmentStaging> =>
        ok({ type: "refused", refusal });
      let size = FAKE_ATTACHMENT_BYTES;
      // A file comes only by a handle the picker or the open panel gave, as in the back end.
      if (request.source.type === "picked" && !context.attachments.picked.has(request.source.handle)) {
        return refusedWith({ reason: "sourceUnavailable" });
      }
      if (request.source.type === "chosen") {
        // Taken once, whatever comes of it; a handle never given names nothing.
        const file = chosen.get(request.source.handle);
        chosen.delete(request.source.handle);
        if (!file) return refusedWith({ reason: "sourceUnavailable" });
        size = file.byteCount;
      }
      if (request.source.type === "bytes") {
        const { base64 } = request.source;
        if ((base64.length / 4) * 3 > FAKE_UPLOAD_LIMITS.maxInlineBytes + 3) return refusedWith({ reason: "attachmentTooLarge" });
        try {
          size = atob(base64).length;
        } catch {
          return refusedWith({ reason: "sourceUnavailable" });
        }
      }
      const prepared = prepare(request, size, Math.floor(Date.now() / 1000));
      if ("reason" in prepared) return refusedWith(prepared);
      const transfer = start(transferId, "copy", [prepared.plaintextSize]);
      if (!transfer) return runtimeError("a transfer needs a name of its own");
      try {
        const held = current(accountIdHex, revision)?.known.draft.draft?.mediaAttachments ?? [];
        const total = held.reduce((sum, { plaintextSize }) => sum + plaintextSize + TAG, prepared.plaintextSize + TAG);
        if (total > FAKE_UPLOAD_LIMITS.maxBatchCiphertextBytes) {
          return refusedWith({ reason: "exceedsTransferLimit", attachmentCount: held.length + 1 });
        }
        if (!(await run(transfer, 1, prepared.plaintextSize))) return ok({ type: "cancelled" } as DraftAttachmentStaging);
        // A draft that changed during the copy discards it.
        const now = current(accountIdHex, revision);
        if (!now) return conflict;
        const existing = now.known.draft.draft;
        if (existing?.mediaAttachments.some(({ id }) => id === request.attachmentId) || request.attachmentId.trim() === "") {
          return fail({ code: "InvalidMessageDraft", details: "attachment ids must be unique" });
        }
        if (request.source.type === "bytes") kept.set(request.attachmentId, atob(request.source.base64));
        const at = Date.now();
        const draft = conversations.setDraft(accountIdHex, now.groupIdHex, {
          groupIdHex: now.groupIdHex,
          content: existing?.content ?? "",
          replyToMessageIdHex: existing?.replyToMessageIdHex ?? null,
          mediaAttachments: [
            ...(existing?.mediaAttachments ?? []),
            { ...prepared, id: request.attachmentId, fileBacked: true, kind: kindOf(prepared.mediaType, prepared.fileName) },
          ],
          createdAtMs: existing?.createdAtMs ?? at,
          updatedAtMs: at,
        });
        return ok({ type: "staged", draft } as DraftAttachmentStaging);
      } finally {
        transfers.delete(transferId);
      }
    },

    async uploadDraftAttachments(scopeId: string, revision: string, attachmentIds: string[], transferId: string) {
      const accountIdHex = context.subscriptions.accountOf(scopeId);
      const checked: OpenCommandResult<null> = inScope(scopeId, true, () => ok(null));
      if (checked.status === "error" || accountIdHex === undefined) return checked as OpenCommandResult<never>;
      const now = current(accountIdHex, revision);
      if (!now) return conflict;
      const held = now.known.draft.draft?.mediaAttachments ?? [];
      const named = attachmentIds.map((id) => held.find((attachment) => attachment.id === id));
      if (attachmentIds.length === 0 || attachmentIds.length > 64 || new Set(attachmentIds).size < attachmentIds.length) {
        return fail({ code: "InvalidMessageDraft", details: "draft uploads take 1 to 64 distinct attachment ids" });
      }
      const sizes = named.map((attachment) => attachment?.plaintextSize ?? 0);
      if (sizes.reduce((sum, size) => sum + size + TAG, 0) > FAKE_UPLOAD_LIMITS.maxBatchCiphertextBytes) {
        return ok({ type: "refused", refusal: { reason: "exceedsTransferLimit", attachmentCount: attachmentIds.length } } as DraftAttachmentUpload);
      }
      if (named.includes(undefined)) return fail({ code: "InvalidMessageDraft", details: "draft attachment is missing" });
      const transfer = start(transferId, "upload", sizes);
      if (!transfer) return runtimeError("a transfer needs a name of its own");
      try {
        const total = 3 * Math.max(...sizes.map((size) => size + TAG));
        if (!(await run(transfer, 4, total))) return ok({ type: "cancelled" } as DraftAttachmentUpload);
        const references = named.flatMap((attachment) =>
          attachment
            ? [
                described({
                  locators: [],
                  ciphertextSha256: hex(32),
                  plaintextSha256: hex(32),
                  nonceHex: hex(12),
                  fileName: attachment.fileName,
                  mediaType: attachment.mediaType,
                  version: "v2",
                  sourceEpoch: "1",
                  sourceEpochIdentity: null,
                  dim: attachment.dim,
                  thumbhash: attachment.thumbhash,
                }),
              ]
            : [],
        );
        lastUpload += 1;
        const uploadId = String(lastUpload);
        uploads.set(uploadId, { groupIdHex: now.groupIdHex, references });
        const attachments = references.map(({ fileName, mediaType, dim, thumbhash }, index) => ({
          fileName,
          mediaType,
          dim,
          thumbhash,
          encryptedSizeBytes: (sizes[index] ?? 0) + TAG,
        }));
        return ok({ type: "uploaded", uploadId, attachments } as DraftAttachmentUpload);
      } finally {
        transfers.delete(transferId);
      }
    },

    async sendMessageDraftWithUploads(scopeId: string, revision: string, uploadId: string, clientToken: string) {
      return inScope<LocalSendAcceptance>(scopeId, true, (accountIdHex) => {
        if (clientToken === "" || bytes(clientToken) > 128) return runtimeError("client token must contain 1 to 128 UTF-8 bytes");
        const key = `${accountIdHex} ${revision} ${uploadId} ${clientToken}`;
        const earlier = sends.get(key);
        if (earlier) return ok({ clientToken, messageIdHex: earlier });
        const now = current(accountIdHex, revision);
        if (!now) return conflict;
        const upload = uploads.get(uploadId);
        if (!upload || upload.groupIdHex !== now.groupIdHex) {
          return refused({ code: "InvalidMessageDraft", details: "the attachments' upload is not known here: upload them again" });
        }
        const draft = now.known.draft.draft;
        const held = draft?.mediaAttachments ?? [];
        const matches =
          held.length === upload.references.length &&
          held.every((attachment, index) => upload.references[index]?.fileName === attachment.fileName);
        if (!draft || !matches) {
          return refused({ code: "InvalidMessageDraft", details: "prepared media must match the selected draft" });
        }
        const { groupIdHex } = now;
        const messageIdHex = conversations.addOwn(accountIdHex, groupIdHex, {
          text: draft.content,
          tags: [],
          clientToken,
          replyTo: draft.replyToMessageIdHex,
        });
        const media = upload.references.map((reference, attachmentIndex) => ({ type: "accepted" as const, attachmentIndex, reference }));
        conversations.changeMessage(accountIdHex, groupIdHex, messageIdHex, { timeline: { media } });
        conversations.setDraft(accountIdHex, groupIdHex, null);
        sends.set(key, messageIdHex);
        const publish = () => conversations.publish(accountIdHex, groupIdHex, messageIdHex);
        // Without a relay it waits for one: media never goes by radio.
        if (context.radio.internet()) setTimeout(publish, 0);
        else context.radio.sentOffline(accountIdHex, groupIdHex, messageIdHex, publish);
        return ok({ clientToken, messageIdHex });
      });
    },

    async sendOutgoingText(
      scopeId: string,
      groupIdHex: string,
      text: string,
      replyToMessageIdHex: string | null,
      outgoingId: string,
      clientToken: string,
    ) {
      return inChat<OutgoingMedia>(scopeId, groupIdHex, true, (accountIdHex, group, known) => {
        if (!known) return refused({ code: "Runtime", details: "not found" });
        if (clientToken === "" || bytes(clientToken) > 128) return runtimeError("client token must contain 1 to 128 UTF-8 bytes");
        if (!/^[A-Za-z0-9-]{1,64}$/.test(outgoingId) || outbox.some(({ message }) => message.id === outgoingId)) {
          return fail({ code: "InvalidMessageDraft", details: "an outgoing message needs a name of its own" });
        }
        // As `optional_message_id_hex` in core/crates/marmot/src/ids.rs: a blank target answers nothing.
        const target = replyToMessageIdHex?.trim() ? parsedId(replyToMessageIdHex) : null;
        if (target !== null && typeof target !== "string") return refused(target);
        if (text.trim() === "") return fail({ code: "InvalidMessageDraft", details: "a text message has text" });
        if (tooLong(text)) return fail({ code: "MessageTooLong", maximum: FAKE_MESSAGE_LENGTH });
        if (full(accountIdHex, group)) return fail({ code: "GroupSendQueueFull", groupIdHex: group });
        const message: OutgoingMedia = {
          id: outgoingId,
          groupIdHex: group,
          clientToken,
          text,
          replyToMessageIdHex: target,
          sentAt: Math.floor(Date.now() / 1000),
          attachments: [],
          state: { type: "sending" },
          handingOver: false,
        };
        const item: FakeOutgoing = { accountIdHex, message, bytes: [] };
        outbox.push(item);
        told(item);
        deliver(item);
        return ok(message);
      });
    },

    async sendDraftMedia(scopeId: string, revision: string, attachmentIds: string[], outgoingId: string, clientToken: string) {
      const accountIdHex = context.subscriptions.accountOf(scopeId);
      const checked: OpenCommandResult<null> = inScope(scopeId, true, () => ok(null));
      if (checked.status === "error" || accountIdHex === undefined) return checked as OpenCommandResult<never>;
      if (clientToken === "" || bytes(clientToken) > 128) return runtimeError("client token must contain 1 to 128 UTF-8 bytes");
      if (!/^[A-Za-z0-9-]{1,64}$/.test(outgoingId) || outbox.some(({ message }) => message.id === outgoingId)) {
        return fail({ code: "InvalidMessageDraft", details: "an outgoing message needs a name of its own" });
      }
      const now = current(accountIdHex, revision);
      if (!now) return conflict;
      const draft = now.known.draft.draft;
      const held = draft?.mediaAttachments ?? [];
      const named = attachmentIds.map((id) => held.find((attachment) => attachment.id === id));
      if (!draft || attachmentIds.length === 0) return fail({ code: "InvalidMessageDraft", details: "a media message has attachments" });
      if (named.includes(undefined)) return fail({ code: "InvalidMessageDraft", details: "draft attachment is missing" });
      const attachments = named.flatMap((attachment): OutgoingAttachment[] =>
        attachment
          ? [
              {
                id: attachment.id,
                fileName: attachment.fileName,
                mediaType: attachment.mediaType,
                plaintextSize: attachment.plaintextSize,
                dim: attachment.dim ?? null,
                thumbhash: attachment.thumbhash ?? null,
                durationSeconds: attachment.durationSeconds ?? null,
                kind: attachment.kind,
                isGif: natureOf(attachment.mediaType, attachment.fileName).isGif,
              },
            ]
          : [],
      );
      const message: OutgoingMedia = {
        id: outgoingId,
        groupIdHex: now.groupIdHex,
        clientToken,
        text: draft.content,
        replyToMessageIdHex: draft.replyToMessageIdHex,
        sentAt: Math.floor(Date.now() / 1000),
        attachments,
        state: { type: "sending" },
        handingOver: false,
      };
      const item: FakeOutgoing = { accountIdHex, message, bytes: attachmentIds.map((id) => kept.get(id)) };
      // The draft lets go of them, of its text and of its answer.
      const left = held.filter(({ id }) => !attachmentIds.includes(id));
      const at = Date.now();
      const saved = conversations.setDraft(
        accountIdHex,
        now.groupIdHex,
        left.length === 0
          ? null
          : {
              groupIdHex: now.groupIdHex,
              content: "",
              replyToMessageIdHex: null,
              mediaAttachments: left,
              createdAtMs: draft.createdAtMs,
              updatedAtMs: at,
            },
      );
      outbox.push(item);
      told(item);
      deliver(item);
      return ok<SentDraftMedia>({ outgoing: message, draft: saved });
    },

    async outgoingMedia(scopeId: string, groupIdHex: string) {
      return inScope<OutgoingMedia[]>(scopeId, false, (accountIdHex) =>
        ok(
          outbox
            .filter((item) => item.accountIdHex === accountIdHex && item.message.groupIdHex.toLowerCase() === groupIdHex.toLowerCase())
            .map(({ message }) => message),
        ),
      );
    },

    async retryOutgoingMedia(scopeId: string, outgoingId: string, clientToken: string) {
      return inScope<OutgoingMedia | null>(scopeId, true, (accountIdHex) => {
        if (clientToken === "" || bytes(clientToken) > 128) return runtimeError("client token must contain 1 to 128 UTF-8 bytes");
        const item = outgoingOf(accountIdHex, outgoingId);
        if (item?.message.state.type !== "failed") return ok(null);
        item.message = { ...item.message, clientToken, state: { type: "sending" } };
        told(item);
        deliver(item);
        return ok(item.message);
      });
    },

    async discardOutgoingMedia(scopeId: string, outgoingId: string) {
      return inScope<boolean>(scopeId, false, (accountIdHex) => {
        const item = outgoingOf(accountIdHex, outgoingId);
        if (item?.message.state.type !== "failed") return ok(false);
        outbox.splice(outbox.indexOf(item), 1);
        moved(item);
        return ok(true);
      });
    },

    async readOutgoingMedia(scopeId: string, outgoingId: string, index: number, offset: string, limit: number) {
      return inScope<string | null>(scopeId, false, (accountIdHex) => {
        if (limit < 1 || limit > MiB) return fail({ code: "InvalidMessageDraft", details: "invalid attachment byte range" });
        const item = outgoingOf(accountIdHex, outgoingId);
        const attachment = item?.message.attachments[index];
        if (!item || !attachment || item.message.state.type === "sent") return ok(null);
        const length = Math.max(0, Math.min(limit, attachment.plaintextSize - Number(offset)));
        const source = item.bytes[index];
        if (source !== undefined) return ok(btoa(source.slice(Number(offset), Number(offset) + length)));
        return ok(btoa("\0".repeat(length)));
      });
    },

    async releaseDraftUpload(scopeId: string, uploadId: string) {
      return inScope<null>(scopeId, false, () => {
        uploads.delete(uploadId);
        return ok(null);
      });
    },

    async draftTransferProgress(scopeId: string, transferId: string) {
      return inScope<TransferProgress | null>(scopeId, false, () => ok(progressOf(transferId)));
    },

    async cancelDraftTransfer(scopeId: string, transferId: string) {
      return inScope<null>(scopeId, false, () => {
        const transfer = transfers.get(transferId);
        if (transfer) transfer.cancelled = true;
        return ok(null);
      });
    },

    async readDraftAttachment(scopeId: string, revision: string, attachmentId: string, offset: string, limit: number) {
      return inScope<string | null>(scopeId, false, (accountIdHex) => {
        if (limit < 1 || limit > MiB) return fail({ code: "InvalidMessageDraft", details: "invalid attachment byte range" });
        const now = current(accountIdHex, revision);
        if (!now) return conflict;
        const attachment = now.known.draft.draft?.mediaAttachments.find(({ id }) => id === attachmentId);
        if (!attachment) return ok(null);
        const length = Math.max(0, Math.min(limit, attachment.plaintextSize - Number(offset)));
        // The bytes that came, so a preview shows them; a picked file has none here.
        const source = kept.get(attachmentId);
        if (source !== undefined) return ok(btoa(source.slice(Number(offset), Number(offset) + length)));
        return ok(btoa("\0".repeat(length)));
      });
    },
  };
}) satisfies FakeArea;
