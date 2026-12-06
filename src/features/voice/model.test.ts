// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: the cases of whitenoise-ios/whitenoise-iosTests (ComposerDictationPresentation.sendsOnFinish,
// MediaDraftProcessor.draftsKept and preparedVoiceAttachment, appendMediaDraft) and of ConversationView.addVoiceRecording
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CommandError } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { createFakeBackend, fakePeople } from "../../backend/fake";
import { FAKE_TRANSFER_STEP_MS } from "../../backend/fake/areas/media_write";
import { seedChats } from "../../backend/fake/chats";
import { toasts } from "../../ui";
import { createAttachments } from "../conversation/attach/model";
import { createOutgoing } from "../conversation/attach/outgoing";
import { createComposer } from "../conversation/composer/model";
import { qualityKey, setSendQuality } from "../media/quality";
import { spokenWav } from "./fixtures";
import { createVoice, draftsKept, recordingFailureText, sendsOnFinish, voiceFileName } from "./model";
import { RecordingFailure, type VoiceRecording } from "./recorder";

const self = fakePeople[0]?.accountIdHex ?? "";
const groupIdHex = seedChats(self).find(({ row }) => row.title === "Ana")?.row.groupIdHex ?? "";
const pass = (milliseconds = 0) => vi.advanceTimersByTimeAsync(milliseconds);

beforeEach(() => void vi.useFakeTimers({ now: new Date("2026-03-02T09:30:00Z") }));
afterEach(() => {
  toasts.dismiss();
  vi.useRealTimers();
});

async function settle(steps = 40) {
  for (let step = 0; step < steps; step += 1) await pass(FAKE_TRANSFER_STEP_MS);
}

async function open() {
  const backend = createFakeBackend();
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
  const composer = createComposer({ backend, scopeId, groupIdHex });
  const attach = createAttachments({ backend, scopeId, groupIdHex, composer, outgoing: createOutgoing(backend, scopeId, self) });
  const voice = createVoice({ backend, scopeId, composer, attach });
  await pass();
  return { backend, scopeId, composer, attach, voice };
}

const recording = (seconds = 3): VoiceRecording => ({
  blob: spokenWav(seconds),
  mediaType: "audio/mp4",
  durationSeconds: seconds,
  waveformSamples: Array.from({ length: 36 }, (_, index) => 0.1 + (index % 6) / 10),
});

describe("the rules", () => {
  test("a hold sends at its end only when the composer is as it was and nothing is edited", () => {
    const before = { text: "", attachmentIds: [], replyTo: null };
    expect(sendsOnFinish(false, before, { ...before })).toBe(true);
    expect(sendsOnFinish(true, before, { ...before })).toBe(false);
    expect(sendsOnFinish(false, null, before)).toBe(false);
    expect(sendsOnFinish(false, before, { ...before, text: "Hi" })).toBe(false);
    expect(sendsOnFinish(false, before, { ...before, attachmentIds: ["a"] })).toBe(false);
    expect(sendsOnFinish(false, before, { ...before, replyTo: "ab" })).toBe(false);
  });

  test("new sound takes the place of other sound, and of nothing else; anything else keeps everything", () => {
    const of = (fileName: string, mediaType: string) => ({ fileName, mediaType });
    const drafts = [of("a.m4a", "audio/mp4"), of("b.jpg", "image/jpeg"), of("c.mp3", "audio/mpeg")];
    expect(draftsKept(drafts, true)).toEqual([of("b.jpg", "image/jpeg")]);
    expect(draftsKept(drafts, false)).toEqual(drafts);
  });

  test("names a recording voice-<seconds>, as the recorder does", () => {
    const at = Date.parse("2026-03-02T09:30:00Z");
    expect(voiceFileName("audio/mp4", at)).toBe(`voice-${at / 1000}.m4a`);
    expect(voiceFileName("audio/webm;codecs=opus", at)).toBe(`voice-${at / 1000}.webm`);
  });

  test("says White Noise's sentences when it cannot record", () => {
    expect(recordingFailureText(new RecordingFailure("permissionDenied"))).toBe("Microphone access is needed to record voice messages.");
    expect(recordingFailureText(new RecordingFailure("startFailed"))).toBe("Voice recording could not start.");
  });
});

describe("a recording", () => {
  test("goes into the draft as a voice note with its length and waveform, in place of the text", async () => {
    const { backend, composer, voice } = await open();
    composer.setText("This goes");
    const added = voice.add(recording());
    expect(voice.adding()).toBe(true);
    await settle();
    expect(await added).toBe(true);
    expect(voice.adding()).toBe(false);
    const [, , request] = backend.calls("stageDraftAttachment").at(-1) ?? [];
    expect(request).toMatchObject({ voice: true, mediaType: "audio/mp4", durationSeconds: 3, fileName: expect.stringMatching(/^voice-\d+\.m4a$/) });
    expect((request as { waveformSamples: number[] }).waveformSamples).toHaveLength(36);
    expect(composer.state().text).toBe("");
    expect(composer.state().attachments).toHaveLength(1);
    expect(composer.state().attachments[0]).toMatchObject({ mediaType: "audio/mp4", durationSeconds: 3 });
    // Nothing is sent without being asked to.
    expect(backend.calls("sendDraftMedia")).toHaveLength(0);
    // Its bytes are at hand to listen to.
    expect(voice.recordedBytes(composer.state().attachments[0]?.id ?? "")).not.toBeNull();
  });

  test("takes the place of the voice note before it", async () => {
    const { composer, voice } = await open();
    void voice.add(recording(2));
    await settle();
    const [first] = composer.state().attachments;
    void voice.add(recording(5));
    await settle();
    expect(composer.state().attachments).toHaveLength(1);
    expect(composer.state().attachments[0]?.durationSeconds).toBe(5);
    expect(voice.recordedBytes(first?.id ?? "")).toBeNull();
  });

  test("takes the place of a picked sound file, and a picked one of it", async () => {
    const { attach, composer, voice } = await open();
    const picked = attach.add([new File(["ID3"], "Song.mp3", { type: "audio/mpeg" })], "picked");
    await settle();
    await picked;
    void voice.add(recording(4));
    await settle();
    expect(composer.state().attachments.map(({ durationSeconds }) => durationSeconds)).toEqual([4]);
    composer.setText("Gone too");
    const again = attach.add([new File(["ID3"], "Other.mp3", { type: "audio/mpeg" })], "picked");
    await settle();
    await again;
    expect(composer.state().attachments.map(({ fileName }) => fileName)).toEqual(["Other.mp3"]);
    expect(composer.state().text).toBe("");
  });

  test("is staged at the Sent Media Quality chosen on this device", async () => {
    const { backend, voice } = await open();
    setSendQuality("high");
    try {
      void voice.add(recording());
      await settle();
      const [, , request] = backend.calls("stageDraftAttachment").at(-1) ?? [];
      expect(request).toMatchObject({ voice: true, quality: "high" });
    } finally {
      localStorage.removeItem(qualityKey);
    }
  });

  test("is sent at once when the hold ended it and nothing changed meanwhile", async () => {
    const { backend, composer, voice } = await open();
    const sent = vi.fn();
    voice.holdBegan();
    void voice.add(recording(), { sendsWhenReady: true, onSent: sent });
    await settle();
    expect(backend.calls("sendDraftMedia")).toHaveLength(1);
    expect(sent).toHaveBeenCalledOnce();
    expect(composer.state().attachments).toEqual([]);
  });

  test("waits in the draft when the composer changed during the hold, or a message is edited", async () => {
    const { backend, composer, voice } = await open();
    voice.holdBegan();
    composer.setText("Meanwhile");
    void voice.add(recording(), { sendsWhenReady: true });
    await settle();
    expect(backend.calls("sendDraftMedia")).toHaveLength(0);
    expect(composer.state().attachments).toHaveLength(1);

    voice.holdBegan();
    void voice.add(recording(), { sendsWhenReady: true, isEditing: true });
    await settle();
    expect(backend.calls("sendDraftMedia")).toHaveLength(0);
  });

  test("is not added beside ten other attachments", async () => {
    const { attach, composer, voice } = await open();
    const files = Array.from({ length: 10 }, (_, index) => new File(["%PDF"], `p${index}.pdf`, { type: "application/pdf" }));
    void attach.add(files, "picked");
    await settle(80);
    expect(composer.state().attachments).toHaveLength(10);
    const warning = vi.spyOn(toasts, "warning");
    expect(await voice.add(recording())).toBe(false);
    expect(warning).toHaveBeenCalledWith({ title: "You can send up to 10 attachments at once" });
    warning.mockRestore();
  });

  test("that could not be added says so", async () => {
    const { backend, composer, voice } = await open();
    const failure: CommandError = { code: "AccountWorkerBusy" };
    backend.fail("stageDraftAttachment", failure);
    const error = vi.spyOn(toasts, "error");
    const added = voice.add(recording());
    await settle();
    expect(await added).toBe(false);
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't add attachment" }));
    expect(composer.state().attachments).toEqual([]);
    error.mockRestore();
  });

  test("that could not start says so in a toast", async () => {
    const { voice } = await open();
    const error = vi.spyOn(toasts, "error");
    voice.recordingFailed(new RecordingFailure("permissionDenied"));
    expect(error).toHaveBeenCalledWith({
      title: "Couldn't record audio",
      message: "Microphone access is needed to record voice messages.",
    });
    error.mockRestore();
  });

  test("can be taken out of the draft again", async () => {
    const { composer, voice } = await open();
    void voice.add(recording());
    await settle();
    const [note] = composer.state().attachments;
    void voice.remove(note?.id ?? "");
    await settle();
    expect(composer.state().attachments).toEqual([]);
  });
});
