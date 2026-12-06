// SPDX-License-Identifier: AGPL-3.0-only
// The sounds of a call that rings: the ringtone of an incoming call, and the ringback a caller hears while it rings at the
// other end. White Noise and Pika's apps have no call sounds of their own to follow, and the design has none: they are
// tones made with the Web Audio API, so the app ships no sound files. docs/calls.md, "Sounds".
import { useEffect } from "react";
import type { CallPhase } from "./machine";

export type CallTone = "ringtone" | "ringback";

/** A tone of one or more sine waves together, on for `onMs` and off for `offMs`, over and over. */
export interface TonePattern {
  frequencies: readonly number[];
  onMs: number;
  offMs: number;
  /** Loudness, 0 to 1. */
  gain: number;
}

export const tonePatterns: Record<CallTone, TonePattern> = {
  // The European ringback tone (CEPT, ETSI TR 101 041): 425 Hz, one second on, four off.
  ringback: { frequencies: [425], onMs: 1_000, offMs: 4_000, gain: 0.12 },
  // A ring of two tones together, more often than the ringback, so that it is told apart from it.
  ringtone: { frequencies: [440, 480], onMs: 1_500, offMs: 2_500, gain: 0.2 },
};

/** The sound of each phase: the ringtone while it rings here, the ringback while it rings there, else none. */
export function toneOf(phase: CallPhase): CallTone | null {
  if (phase === "ringingIn") return "ringtone";
  if (phase === "ringingOut") return "ringback";
  return null;
}

/**
 * The tone the app itself plays in `phase`. On a phone the system rings a call that rings here (the call plugin, #1000:
 * CallKit's ringing, or Android's call notification), so the app plays only the ringback there.
 */
export function appTone(phase: CallPhase, systemRings: boolean): CallTone | null {
  const tone = toneOf(phase);
  return tone === "ringtone" && systemRings ? null : tone;
}

/** What `playTone` needs of the Web Audio API's `AudioContext`. */
export type ToneContext = Pick<AudioContext, "currentTime" | "destination" | "createOscillator" | "createGain" | "resume" | "close">;

const RAMP_S = 0.02;

/** Plays `pattern` until the returned function is called. Plays nothing without a context. */
export function playTone(pattern: TonePattern, context: ToneContext | null): () => void {
  if (!context) return () => {};
  // An app that was not touched yet may start the context suspended.
  void context.resume().catch(() => {});
  const burst = () => {
    const start = context.currentTime;
    const end = start + pattern.onMs / 1_000;
    const gain = context.createGain();
    // A short ramp at either end, so that the tone does not click.
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(pattern.gain / pattern.frequencies.length, start + RAMP_S);
    gain.gain.setValueAtTime(pattern.gain / pattern.frequencies.length, end - RAMP_S);
    gain.gain.linearRampToValueAtTime(0, end);
    gain.connect(context.destination);
    for (const frequency of pattern.frequencies) {
      const oscillator = context.createOscillator();
      oscillator.frequency.value = frequency;
      oscillator.connect(gain);
      oscillator.start(start);
      oscillator.stop(end);
    }
  };
  burst();
  const timer = setInterval(burst, pattern.onMs + pattern.offMs);
  return () => {
    clearInterval(timer);
    void context.close().catch(() => {});
  };
}

const webAudio = (): ToneContext | null => (typeof AudioContext === "undefined" ? null : new AudioContext());

/** Plays the sound of `phase` while the call is in it. `createContext` is for tests. */
export function useCallSounds(phase: CallPhase, createContext: () => ToneContext | null = webAudio): void {
  const tone = toneOf(phase);
  useEffect(() => {
    if (!tone) return;
    return playTone(tonePatterns[tone], createContext());
  }, [tone, createContext]);
}
