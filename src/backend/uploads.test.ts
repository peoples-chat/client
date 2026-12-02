// SPDX-License-Identifier: AGPL-3.0-only
// Attachments into a draft and out with it, over the fake, and what the real commands send. After the cases of
// whitenoise-ios's MediaFileUpload and MediaDraftProcessor tests.
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachmentRefusalText } from "../i18n/attachmentRefusal";
import type { DraftAttachmentRequest, OpenCommandResult, TransferProgress } from "./backend";
import { createFakeBackend, fakePeople } from "./fake";
import { FAKE_TRANSFER_STEP_MS, FAKE_UPLOAD_LIMITS } from "./fake/areas/media_write";
import { createTauriBackend } from "./tauri";
import { bytesSource, PROGRESS_POLL_MS, sendDraftWithAttachments, stageAttachment } from "./uploads";

const [alice] = fakePeople;
if (!alice) throw new Error("the fake knows nobody");
/** The fake numbers its chats in the order of its list; this one has no draft. */
const ana = (2).toString(16).padStart(32, "0");

beforeEach(() => void vi.useFakeTimers({ now: 1_800_000_000_000 }));
afterEach(() => {
  clearMocks();
  vi.useRealTimers();
});

async function data<Data>(answer: Promise<OpenCommandResult<Data>>): Promise<Data> {
  const result = await answer;
  if (result.status === "error") throw new Error(result.error.code);
  return result.data;
}

async function signedIn() {
  const backend = createFakeBackend();
  const { scopeId } = await data(backend.commands.activateAccountScope(alice?.npub ?? ""));
  const draft = () => data(backend.commands.selectedMessageDraft(scopeId, ana));
  return { backend, commands: backend.commands, scopeId, draft };
}

const picture = (attachmentId: string): DraftAttachmentRequest => ({
  attachmentId,
  source: { type: "bytes", base64: btoa("pretend this is a photo") },
  fileName: "Holiday photo.png",
  mediaType: "image/png",
});

/** Runs the fake's timers until `promise` settles. */
async function settled<T>(promise: Promise<T>): Promise<T> {
  let done = false;
  const watched = promise.finally(() => {
    done = true;
  });
  // Handled where it is awaited; not a rejection nobody waits for meanwhile.
  watched.catch(() => undefined);
  for (let step = 0; step < 100 && !done; step += 1) await vi.advanceTimersByTimeAsync(FAKE_TRANSFER_STEP_MS);
  return watched;
}

describe("adding to the draft", () => {
  it("adds a picture as the JPEG it becomes, and moves the revision on", async () => {
    const { backend, scopeId, draft } = await signedIn();
    const before = await draft();
    const staged = await settled(stageAttachment(backend, scopeId, before.revision, picture("p1")).done);
    if (staged.type !== "staged") throw new Error(staged.type);
    expect(staged.draft.revision).not.toBe(before.revision);
    expect(staged.draft.draft?.mediaAttachments).toEqual([
      expect.objectContaining({ id: "p1", fileName: "Holiday-photo.png.jpg", mediaType: "image/jpeg", fileBacked: true }),
    ]);
    expect(await draft()).toEqual(staged.draft);
    // The old revision is a conflict, and nothing is added.
    const late = stageAttachment(backend, scopeId, before.revision, picture("p2")).done;
    await expect(settled(late)).rejects.toThrow("MessageDraftRevisionConflict");
  });

  it("refuses what cannot be sent with White Noise's sentences", async () => {
    const { backend, scopeId, draft } = await signedIn();
    const { revision } = await draft();
    const program = stageAttachment(backend, scopeId, revision, {
      attachmentId: "x",
      source: { type: "bytes", base64: btoa("MZ") },
      fileName: "setup.exe",
    });
    const refused = await settled(program.done);
    expect(refused).toEqual({ type: "refused", refusal: { reason: "unsupportedAttachment" } });
    if (refused.type !== "refused") throw new Error(refused.type);
    expect(attachmentRefusalText(refused.refusal)).toBe("That file type is not supported.");
    expect(attachmentRefusalText({ reason: "unsupportedImage" })).toBe("That image could not be opened.");
    expect(attachmentRefusalText({ reason: "attachmentTooLarge" })).toBe("That attachment is too large to send.");
    expect(attachmentRefusalText({ reason: "encodingFailed" })).toBe("That attachment could not be prepared.");
    expect(attachmentRefusalText({ reason: "sourceUnavailable" })).toBe("That attachment could not be prepared.");
    expect(attachmentRefusalText({ reason: "exceedsTransferLimit", attachmentCount: 1 })).toBe(
      "That attachment is too large to send.",
    );
    expect(attachmentRefusalText({ reason: "exceedsTransferLimit", attachmentCount: 3 })).toBe(
      "These attachments are too large to send together.",
    );
    expect((await draft()).draft).toBeNull();
  });

  it("gives a voice note its 36 heights and a sound file its type", async () => {
    const { backend, scopeId, draft } = await signedIn();
    const recording = await bytesSource(new Blob([new Uint8Array([1, 2, 3])], { type: "audio/mp4" }));
    const note = stageAttachment(backend, scopeId, (await draft()).revision, {
      attachmentId: "v",
      source: recording,
      voice: true,
      durationSeconds: 1.5,
      waveformSamples: [0.2, 0.9],
    });
    const staged = await settled(note.done);
    if (staged.type !== "staged") throw new Error(staged.type);
    const [attachment] = staged.draft.draft?.mediaAttachments ?? [];
    expect(attachment?.fileName).toMatch(/^voice-\d+\.m4a$/);
    expect(attachment?.mediaType).toBe("audio/mp4");
    expect(attachment?.durationSeconds).toBe(1.5);
    expect(attachment?.waveformSamples).toHaveLength(36);
    expect(attachment?.plaintextSize).toBe(3);
  });

  it("knows the limits the screens check before reading a file", async () => {
    const { commands } = await signedIn();
    expect(await commands.mediaUploadLimits()).toEqual(FAKE_UPLOAD_LIMITS);
    expect(FAKE_UPLOAD_LIMITS.maxAttachmentCount).toBe(10);
  });
});

describe("sending the draft", () => {
  it("uploads the attachments with progress and sends them with the text", async () => {
    const { backend, commands, scopeId, draft } = await signedIn();
    const first = await draft();
    const saved = await data(commands.saveMessageDraftInputsIfRevision(scopeId, first.revision, "Look!", null, []));
    const staged = await settled(stageAttachment(backend, scopeId, saved.revision, picture("p1")).done);
    if (staged.type !== "staged") throw new Error(staged.type);

    const seen: TransferProgress[] = [];
    const sending = sendDraftWithAttachments(backend, scopeId, staged.draft.revision, ["p1"], "token-1", (progress) =>
      seen.push(progress),
    );
    await vi.advanceTimersByTimeAsync(PROGRESS_POLL_MS);
    const outcome = await settled(sending.done);
    expect(outcome).toEqual({ type: "sent", acceptance: { clientToken: "token-1", messageIdHex: expect.any(String) } });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(({ fraction }) => fraction !== null && fraction > 0 && fraction <= 1)).toBe(true);
    expect((await draft()).draft).toBeNull();
    // Nothing goes on after it ended.
    const progress = await data(commands.draftTransferProgress(scopeId, sending.transferId));
    expect(progress).toBeNull();
  });

  it("sends nothing when the upload is cancelled, and keeps the draft", async () => {
    const { backend, commands, scopeId, draft } = await signedIn();
    const staged = await settled(stageAttachment(backend, scopeId, (await draft()).revision, picture("p1")).done);
    if (staged.type !== "staged") throw new Error(staged.type);
    const sending = sendDraftWithAttachments(backend, scopeId, staged.draft.revision, ["p1"], "token-2");
    await vi.advanceTimersByTimeAsync(FAKE_TRANSFER_STEP_MS);
    const progress = await data(commands.draftTransferProgress(scopeId, sending.transferId));
    expect(progress?.processedBytes).toBeGreaterThan(0);
    await sending.cancel();
    expect(await settled(sending.done)).toEqual({ type: "cancelled" });
    expect((await draft()).draft?.mediaAttachments.map(({ id }) => id)).toEqual(["p1"]);
  });

  it("refuses an upload that is not known", async () => {
    const { commands, scopeId, draft } = await signedIn();
    const { revision } = await draft();
    const sent = await commands.sendMessageDraftWithUploads(scopeId, revision, "99", "token");
    expect(sent).toMatchObject({ status: "error", error: { code: "InvalidMessageDraft" } });
    expect(await commands.cancelDraftTransfer(scopeId, "nothing")).toEqual({ status: "ok", data: null });
    expect(await commands.releaseDraftUpload(scopeId, "99")).toEqual({ status: "ok", data: null });
  });
});

describe("the real commands", () => {
  it("send what Rust takes", async () => {
    const calls: [string, unknown][] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return null;
    });
    const { commands } = createTauriBackend();
    const request = picture("p1");
    await commands.stageDraftAttachment("1", "7", request, "t1");
    await commands.uploadDraftAttachments("1", "7", ["p1"], "t2");
    await commands.sendMessageDraftWithUploads("1", "7", "3", "token");
    await commands.releaseDraftUpload("1", "3");
    await commands.draftTransferProgress("1", "t2");
    await commands.cancelDraftTransfer("1", "t2");
    await commands.readDraftAttachment("1", "7", "p1", "0", 1024);
    await commands.mediaUploadLimits();
    expect(calls.map(([command]) => command)).toEqual([
      "stage_draft_attachment",
      "upload_draft_attachments",
      "send_message_draft_with_uploads",
      "release_draft_upload",
      "draft_transfer_progress",
      "cancel_draft_transfer",
      "read_draft_attachment",
      "media_upload_limits",
    ]);
    expect(calls[0]?.[1]).toEqual({ scopeId: "1", revision: "7", request, transferId: "t1" });
    expect(calls[2]?.[1]).toEqual({ scopeId: "1", revision: "7", uploadId: "3", clientToken: "token" });
  });
});
