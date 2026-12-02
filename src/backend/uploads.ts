// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Conversation/MediaFileUpload.swift (MediaFileUploadRunner,
// MediaUploadProgressStore, MediaFileUploadFailure) and MessageMediaAttachment.swift (MediaDraftProcessor.Failure)
// What screens do to send attachments: add one to the draft, follow and cancel it, upload the draft's and send them.
// Their refusals have White Noise's sentences in src/i18n/attachmentRefusal.ts.
import type {
  AttachmentRefusal,
  Backend,
  DraftAttachmentRequest,
  DraftAttachmentStaging,
  LocalSendAcceptance,
  TransferProgress,
} from "./backend";
import { unwrap } from "./call";

/** How often progress is asked for, as White Noise's progress store does. */
export const PROGRESS_POLL_MS = 250;

/** A copy or an upload under way. */
export interface Transfer<Outcome> {
  /** The name it has in Rust. */
  readonly transferId: string;
  /** Its outcome. A command's error is thrown as a `BackendError`. */
  readonly done: Promise<Outcome>;
  /** Cancels it: `done` then answers `cancelled`. Once the message is stored, a send is not cancelled. */
  cancel(): Promise<void>;
}

export type SendOutcome =
  | { type: "sent"; acceptance: LocalSendAcceptance }
  | { type: "refused"; refusal: AttachmentRefusal }
  | { type: "cancelled" };

type Progress = (progress: TransferProgress) => void;

/** Asks for progress until `done` settles. Only a change is told. */
function follow(backend: Backend, scopeId: string, transferId: string, done: Promise<unknown>, onProgress?: Progress) {
  if (!onProgress) return;
  let last: string | undefined;
  const poll = async () => {
    const answer = await backend.commands.draftTransferProgress(scopeId, transferId);
    if (answer.status !== "ok" || answer.data === null) return;
    const text = JSON.stringify(answer.data);
    if (text === last) return;
    last = text;
    onProgress(answer.data);
  };
  const timer = setInterval(() => void poll(), PROGRESS_POLL_MS);
  const stop = () => clearInterval(timer);
  done.then(stop, stop);
}

function transfer<Outcome>(
  backend: Backend,
  scopeId: string,
  run: (transferId: string) => Promise<Outcome>,
  onProgress?: Progress,
): Transfer<Outcome> {
  const transferId = crypto.randomUUID();
  const done = run(transferId);
  follow(backend, scopeId, transferId, done, onProgress);
  return {
    transferId,
    done,
    async cancel() {
      await backend.commands.cancelDraftTransfer(scopeId, transferId);
    },
  };
}

/** Adds an attachment to the draft with this revision. Save with the revision of `staged` from then on. */
export function stageAttachment(
  backend: Backend,
  scopeId: string,
  revision: string,
  request: DraftAttachmentRequest,
  onProgress?: Progress,
): Transfer<DraftAttachmentStaging> {
  const run = (transferId: string) =>
    unwrap(backend.commands.stageDraftAttachment(scopeId, revision, request, transferId));
  return transfer(backend, scopeId, run, onProgress);
}

/**
 * Uploads the draft's attachments, in this order, and sends the draft with them and its text. The upload is released
 * afterwards, also when the send failed: a retry uploads again.
 */
export function sendDraftWithAttachments(
  backend: Backend,
  scopeId: string,
  revision: string,
  attachmentIds: string[],
  clientToken: string,
  onProgress?: Progress,
): Transfer<SendOutcome> {
  const { commands } = backend;
  const run = async (transferId: string): Promise<SendOutcome> => {
    const upload = await unwrap(commands.uploadDraftAttachments(scopeId, revision, attachmentIds, transferId));
    if (upload.type !== "uploaded") return upload;
    try {
      const acceptance = await unwrap(commands.sendMessageDraftWithUploads(scopeId, revision, upload.uploadId, clientToken));
      return { type: "sent", acceptance };
    } finally {
      await commands.releaseDraftUpload(scopeId, upload.uploadId);
    }
  };
  return transfer(backend, scopeId, run, onProgress);
}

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
