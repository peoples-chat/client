// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/VoiceRecordingMicrophone.swift (asking for the
// microphone, starting a take, its meter and its clock) and VoiceAudioSession.swift (letting go of the microphone afterwards)
// The web view's microphone: `getUserMedia` and `MediaRecorder`, with an analyser for the level.
import { sendQuality, voiceBitrate } from "../media/quality";
import { audioFormatOf, describeAudioFormat, preferredTypes } from "./format";
import { decibelsOf } from "./rules";
import { type Microphone, RecordingFailure, type Take } from "./recorder";

/** The type this web view records, or null when it cannot record. */
export function recordingType(): string | null {
  if (typeof MediaRecorder === "undefined") return null;
  return preferredTypes.find((type) => MediaRecorder.isTypeSupported?.(type)) ?? "";
}

/** Whether there is a microphone to ask for at all. */
export const canRecord = () =>
  typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getUserMedia === "function" && recordingType() !== null;

async function logFormat(blob: Blob, said: string) {
  const format = audioFormatOf(new Uint8Array(await blob.arrayBuffer()));
  console.info(`voice message: ${describeAudioFormat(format)} (MediaRecorder said ${said || "nothing"})`);
}

const isDenied = (error: unknown) =>
  error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError");

export const webMicrophone: Microphone = {
  async start(): Promise<Take> {
    const type = recordingType();
    if (type === null || !navigator.mediaDevices?.getUserMedia) throw new RecordingFailure("startFailed");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (error) {
      throw new RecordingFailure(isDenied(error) ? "permissionDenied" : "startFailed");
    }
    const release = () => stream.getTracks().forEach((track) => track.stop());
    let recorder: MediaRecorder;
    try {
      // At the bitrate of the Sent Media Quality, as White Noise records (`MediaQuality.audioBitrateBps`).
      recorder = new MediaRecorder(stream, { ...(type && { mimeType: type }), audioBitsPerSecond: voiceBitrate(sendQuality()) });
    } catch {
      release();
      throw new RecordingFailure("startFailed");
    }
    const AudioContextType = globalThis.AudioContext ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    const context = AudioContextType ? new AudioContextType() : null;
    const analyser = context?.createAnalyser() ?? null;
    if (context && analyser) {
      analyser.fftSize = 1024;
      context.createMediaStreamSource(stream).connect(analyser);
    }
    const buffer = new Float32Array(analyser?.fftSize ?? 0);
    const chunks: Blob[] = [];
    recorder.addEventListener("dataavailable", (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    });
    const stopped = new Promise<void>((resolve) => recorder.addEventListener("stop", () => resolve(), { once: true }));
    const startedAt = performance.now();
    let endedAt: number | null = null;
    try {
      recorder.start(250);
    } catch {
      release();
      void context?.close();
      throw new RecordingFailure("startFailed");
    }
    const end = () => {
      endedAt ??= performance.now();
      if (recorder.state !== "inactive") recorder.stop();
      release();
      void context?.close().catch(() => {});
    };
    return {
      seconds: () => ((endedAt ?? performance.now()) - startedAt) / 1000,
      level() {
        if (!analyser) return { average: -160, peak: -160 };
        analyser.getFloatTimeDomainData(buffer);
        return decibelsOf(buffer);
      },
      async stop() {
        end();
        await stopped;
        if (chunks.length === 0) return null;
        const blob = new Blob(chunks, { type: (recorder.mimeType || type || "audio/mp4").split(";")[0] });
        // In a debug build, what this platform really recorded (#420, docs/voice-formats.md): the web inspector shows it.
        if (import.meta.env.DEV) void logFormat(blob, recorder.mimeType || type || "");
        return blob;
      },
      discard() {
        end();
        chunks.length = 0;
      },
    };
  },
};
