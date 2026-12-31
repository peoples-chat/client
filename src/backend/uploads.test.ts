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
import type { Backend } from "./backend";
import { bytesSource } from "./uploads";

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

/** As the core's composer asks for progress. */
const progressEvery = 250;

/** Adds an attachment to the draft of `revision`, as the core's composer does. */
const stageAttachment = (backend: Backend, scopeId: string, revision: string, request: DraftAttachmentRequest) => ({
  done: data(backend.commands.stageDraftAttachment(scopeId, revision, request, crypto.randomUUID())),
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

  it("knows the limits the core checks before a file is read", async () => {
    const { commands } = await signedIn();
    expect(await commands.mediaUploadLimits()).toEqual(FAKE_UPLOAD_LIMITS);
    expect(FAKE_UPLOAD_LIMITS.maxAttachmentCount).toBe(10);
  });
});

describe("sending the draft behind the screen (#1080)", () => {
  async function staged(text: string) {
    const signed = await signedIn();
    const { backend, commands, scopeId, draft } = signed;
    const saved = await data(commands.saveMessageDraftInputsIfRevision(scopeId, (await draft()).revision, text, null, []));
    const answer = await settled(stageAttachment(backend, scopeId, saved.revision, picture("p1")).done);
    if (answer.type !== "staged") throw new Error(answer.type);
    return { ...signed, revision: answer.draft.revision };
  }

  it("takes the attachments and the text out of the draft at once, and sends them with progress", async () => {
    const { commands, scopeId, draft, revision } = await staged("Look!");
    const { outgoing, draft: after } = await data(commands.sendDraftMedia(scopeId, revision, ["p1"], "m1", "token-1"));
    expect(outgoing).toMatchObject({ id: "m1", text: "Look!", clientToken: "token-1", state: { type: "sending" } });
    expect(outgoing.attachments.map(({ id }) => id)).toEqual(["p1"]);
    expect(after.draft).toBeNull();
    expect((await draft()).draft).toBeNull();
    // Its picture, from the kept copy.
    expect(atob((await data(commands.readOutgoingMedia(scopeId, "m1", 0, "0", 4))) ?? "")).toBe("pret");
    const seen: TransferProgress[] = [];
    for (let step = 0; step < 4; step += 1) {
      await vi.advanceTimersByTimeAsync(progressEvery);
      const progress = await data(commands.draftTransferProgress(scopeId, "m1"));
      if (progress) seen.push(progress);
    }
    expect(seen.some(({ fraction }) => fraction !== null && fraction > 0)).toBe(true);
    await settled(new Promise((resolve) => setTimeout(resolve, 20 * FAKE_TRANSFER_STEP_MS)));
    const [sent] = await data(commands.outgoingMedia(scopeId, ana));
    expect(sent?.state).toEqual({ type: "sent" });
    // Nothing goes on after it ended.
    expect(await data(commands.draftTransferProgress(scopeId, "m1"))).toBeNull();
  });

  it("refuses a changed draft, a name in use, and attachments the draft does not have", async () => {
    const { commands, scopeId, revision } = await staged("");
    const missing = await commands.sendDraftMedia(scopeId, revision, ["nope"], "m1", "token");
    expect(missing).toMatchObject({ status: "error", error: { code: "InvalidMessageDraft" } });
    await data(commands.sendDraftMedia(scopeId, revision, ["p1"], "m1", "token"));
    expect(await commands.sendDraftMedia(scopeId, revision, ["p1"], "m2", "token")).toMatchObject({
      status: "error",
      error: { code: "MessageDraftRevisionConflict" },
    });
    expect(await commands.sendDraftMedia(scopeId, revision, ["p1"], "m1", "token")).toMatchObject({ status: "error" });
    // Only a failed one is sent again or discarded.
    expect(await data(commands.retryOutgoingMedia(scopeId, "m1", "token-2"))).toBeNull();
    expect(await data(commands.discardOutgoingMedia(scopeId, "m1"))).toBe(false);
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
    await commands.sendDraftMedia("1", "7", ["p1"], "m1", "token");
    await commands.outgoingMedia("1", "aa");
    await commands.retryOutgoingMedia("1", "m1", "token-2");
    await commands.discardOutgoingMedia("1", "m1");
    await commands.readOutgoingMedia("1", "m1", 0, "0", 1024);
    expect(calls.map(([command]) => command)).toEqual([
      "stage_draft_attachment",
      "upload_draft_attachments",
      "send_message_draft_with_uploads",
      "release_draft_upload",
      "draft_transfer_progress",
      "cancel_draft_transfer",
      "read_draft_attachment",
      "media_upload_limits",
      "send_draft_media",
      "outgoing_media",
      "retry_outgoing_media",
      "discard_outgoing_media",
      "read_outgoing_media",
    ]);
    expect(calls[8]?.[1]).toEqual({ scopeId: "1", revision: "7", attachmentIds: ["p1"], outgoingId: "m1", clientToken: "token" });
    expect(calls[0]?.[1]).toEqual({ scopeId: "1", revision: "7", request, transferId: "t1" });
    expect(calls[2]?.[1]).toEqual({ scopeId: "1", revision: "7", uploadId: "3", clientToken: "token" });
  });
});
