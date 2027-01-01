// SPDX-License-Identifier: AGPL-3.0-only
// Voice messages and a microphone, for tests and the browser build.
import type { FakeEvent } from "../../backend/fake/conversations";
import { ana, fakeReference, self, withMedia } from "../media/fixtures";
import { type Microphone, RecordingFailure, type Take } from "./recorder";

/** Sound that rises and falls as speech does: a hum in bursts, as a WAV file of 8 bits at 8 kHz. */
export function spokenWav(seconds: number): Blob {
  const rate = 8000;
  const samples = Math.max(1, Math.round(seconds * rate));
  const bytes = new Uint8Array(44 + samples);
  const view = new DataView(bytes.buffer);
  const text = (at: number, value: string) => [...value].forEach((letter, index) => view.setUint8(at + index, letter.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  text(36, "data");
  view.setUint32(40, samples, true);
  for (let index = 0; index < samples; index += 1) {
    const time = index / rate;
    const envelope = Math.abs(Math.sin(time * 2.3)) * (0.35 + 0.65 * Math.abs(Math.sin(time * 0.9 + 1)));
    const value = Math.sin(2 * Math.PI * 180 * time) * envelope;
    bytes[44 + index] = Math.round(128 + value * 120);
  }
  return new Blob([bytes], { type: "audio/wav" });
}

export interface FakeMicrophoneOptions {
  /** What starting answers: a take, or why there is none. */
  failure?: "permissionDenied" | "startFailed" | null;
  /** The recorder's clock, in seconds; the page's by default. */
  now?: () => number;
}

/** A microphone that records speech-like levels and hands back that much sound. */
export function fakeMicrophone({ failure = null, now = () => performance.now() / 1000 }: FakeMicrophoneOptions = {}): Microphone & {
  started: number;
  discarded: number;
  live: number;
  bitsPerSecond: number | null;
} {
  const microphone = {
    started: 0,
    discarded: 0,
    /** What the last take was asked to record at. */
    bitsPerSecond: null as number | null,
    /** Takes that have the microphone now. */
    live: 0,
    async start(bitsPerSecond: number | null): Promise<Take> {
      if (failure) throw new RecordingFailure(failure);
      microphone.bitsPerSecond = bitsPerSecond;
      microphone.started += 1;
      microphone.live += 1;
      const startedAt = now();
      let endedAt: number | null = null;
      const seconds = () => (endedAt ?? now()) - startedAt;
      const end = () => {
        if (endedAt === null) microphone.live -= 1;
        endedAt ??= now();
      };
      return {
        seconds,
        level() {
          const at = seconds();
          const loud = -40 + 30 * Math.abs(Math.sin(at * 2.3)) * (0.35 + 0.65 * Math.abs(Math.sin(at * 0.9 + 1)));
          return { average: loud, peak: loud + 6 };
        },
        async stop() {
          end();
          return spokenWav(Math.max(0.1, seconds()));
        },
        discard() {
          if (endedAt === null) microphone.discarded += 1;
          end();
        },
      };
    },
  };
  return microphone;
}

/** A direct chat's voice messages: one that came and one that was sent. */
export const voiceEvents = (): FakeEvent[] => [
  withMedia(ana, "Storm warning for tonight. Are you still coming by tomorrow?"),
  withMedia(self, "Yes, around three. I will bring the spare radio."),
  withMedia(ana, "", fakeReference("voice-1772443560.m4a", "audio/mp4")),
  withMedia(self, "", fakeReference("voice-1772443620.m4a", "audio/mp4")),
];
