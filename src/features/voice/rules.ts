// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/VoiceMessageRecorder.swift (HoldGesturePolicy,
// VoiceRecordingLimit, VoiceRecordingWaveformAccumulator, AudioWaveformPresentation), HoldToRecordChrome.swift
// (VoiceRecordingBubbleMetrics), and whitenoise-mac/whitenoise-mac/Core/Media/AudioPlaybackSpeed.swift,
// VoiceRecordingLevelMeter.swift and VoiceRecordingWaveform.swift
// The rules of recording and playing a voice message, without a screen.

/** A point: how far the finger moved from where the hold began, in CSS pixels. Up and left are negative. */
export interface Translation {
  x: number;
  y: number;
}

/** The hold that records a voice message: slide up to lock it hands-free, slide left to discard it. */
export const holdGesture = {
  lockTranslationY: -78,
  cancelTranslationX: -90,
  /** A press shorter than this is no recording. */
  holdDelayMs: 260,
} as const;

export const shouldLock = ({ y }: Translation) => y <= holdGesture.lockTranslationY;
export const shouldCancel = ({ x }: Translation) => x <= holdGesture.cancelTranslationX;

const unit = (value: number) => Math.min(1, Math.max(0, value));

/** How far toward locking the finger has slid, from 0 to 1. */
export const lockProgress = ({ y }: Translation) => unit(y / holdGesture.lockTranslationY);

/** How far toward cancelling the finger has slid, from 0 to 1. */
export const cancelProgress = ({ x }: Translation) => unit(x / holdGesture.cancelTranslationX);

/** The bubble under the thumb follows the finger, but only left toward cancel and up toward the lock, and no further than either. */
export const thumbOffset = ({ x, y }: Translation): Translation => ({
  x: Math.min(0, Math.max(holdGesture.cancelTranslationX, x)),
  y: Math.min(0, Math.max(holdGesture.lockTranslationY, y)),
});

/** Ten minutes: a recording that reaches it is finished as it is. */
export const maxDurationSeconds = 600;

/** The bubble under the thumb, and its ring that swells with the voice. */
export const recordingBubble = {
  diameter: 84,
  restingHaloScale: 1.08,
  loudestHaloScale: 1.4,
} as const;

export function haloScale(level: number): number {
  const { restingHaloScale, loudestHaloScale } = recordingBubble;
  return restingHaloScale + (loudestHaloScale - restingHaloScale) * unit(level);
}

// The microphone's level

/** Turns decibels into the 0 to 1 heights the live waveform draws (the Mac's `VoiceRecordingLevelMeter`). */
export const levelMeter = {
  /** One bar per 40 ms of recorded sound. */
  sampleIntervalSeconds: 0.04,
  floorDecibels: -52,
  ceilingDecibels: -8,
  peakWeight: 0.4,
  attackSeconds: 0.06,
  releaseSeconds: 0.24,
  minimumAmplitude: 0.06,
  /** Forty minutes of sound. */
  maximumHistorySampleCount: 60_000,
} as const;

export function clampedLevel(amplitude: number): number {
  if (!Number.isFinite(amplitude)) return levelMeter.minimumAmplitude;
  return Math.min(1, Math.max(levelMeter.minimumAmplitude, amplitude));
}

function decibelFraction(decibels: number): number {
  if (!Number.isFinite(decibels)) return 0;
  const { floorDecibels, ceilingDecibels } = levelMeter;
  const bounded = Math.min(ceilingDecibels, Math.max(floorDecibels, decibels));
  return (bounded - floorDecibels) / (ceilingDecibels - floorDecibels);
}

/** The height a level asks for, before smoothing: mostly the average, with some of the peak. */
export function amplitude(averageDecibels: number, peakDecibels: number): number {
  const { peakWeight, minimumAmplitude } = levelMeter;
  const mixed = decibelFraction(averageDecibels) * (1 - peakWeight) + decibelFraction(peakDecibels) * peakWeight;
  return clampedLevel(minimumAmplitude + (1 - minimumAmplitude) * mixed);
}

const coefficient = (timeConstant: number) => (timeConstant > 0 ? 1 - Math.exp(-levelMeter.sampleIntervalSeconds / timeConstant) : 1);

/** Rises fast and falls slowly. The first sample lands where the level is. */
export function smoothed(target: number, previous: number | null): number {
  if (previous === null) return clampedLevel(target);
  const step = coefficient(target > previous ? levelMeter.attackSeconds : levelMeter.releaseSeconds);
  return clampedLevel(previous + (target - previous) * step);
}

/** How many bars this much recorded sound is worth that have not been drawn yet. */
export function barsOwed(recordedSeconds: number, alreadyMetered: number, maximum: number): number {
  if (!Number.isFinite(recordedSeconds) || recordedSeconds <= 0) return 0;
  const owed = Math.floor(recordedSeconds / levelMeter.sampleIntervalSeconds) - alreadyMetered;
  return Math.min(Math.max(0, owed), Math.max(0, maximum));
}

/** Decibels of full scale from samples between -1 and 1: their average power and their peak. */
export function decibelsOf(samples: ArrayLike<number>): { average: number; peak: number } {
  let [sum, peak] = [0, 0];
  for (let index = 0; index < samples.length; index += 1) {
    const value = Math.abs(samples[index] ?? 0);
    sum += value * value;
    peak = Math.max(peak, value);
  }
  const rms = samples.length > 0 ? Math.sqrt(sum / samples.length) : 0;
  const toDecibels = (value: number) => (value > 0 ? 20 * Math.log10(value) : -160);
  return { average: toDecibels(rms), peak: toDecibels(peak) };
}

// Waveforms

/** The heights a sent waveform has. */
export const waveformSampleCount = 36;

/**
 * As `waveform::normalized` on the Rust side (`MediaWaveformAnalyzer.normalized`): `count` heights between 0.05 and 1, each the
 * average of its share; none known is a standing shape.
 */
export function normalizedWaveform(values: readonly (number | null)[], count = waveformSampleCount): number[] {
  if (count <= 0) return [];
  const bounded = values
    .filter((value): value is number => value !== null && Number.isFinite(value))
    .map((value) => Math.min(1, Math.max(0.05, value)));
  if (bounded.length === 0) {
    return Array.from({ length: count }, (_, index) => 0.24 + Math.sin(((index % 9) / 8) * Math.PI) * 0.48);
  }
  if (bounded.length === count) return bounded;
  const size = bounded.length / count;
  return Array.from({ length: count }, (_, index) => {
    const start = Math.floor(index * size);
    const end = Math.min(bounded.length, Math.ceil((index + 1) * size));
    const slice = bounded.slice(start, Math.max(start + 1, end));
    return Math.max(0.08, slice.reduce((sum, value) => sum + value, 0) / slice.length);
  });
}

/** What a finished recording sends: its loudest moment in each of 36 buckets (`persistedSamples`). */
export function persistedSamples(samples: readonly number[], bucketCount = waveformSampleCount): number[] {
  if (bucketCount <= 0) return [];
  const bounded = samples.map((sample) => Math.max(0.05, Math.min(1, sample)));
  if (bounded.length <= bucketCount) return normalizedWaveform(bounded, bucketCount);
  const peaks = Array.from({ length: bucketCount }, () => 0.08);
  bounded.forEach((sample, index) => {
    const bucket = Math.min(bucketCount - 1, Math.floor((index * bucketCount) / bounded.length));
    peaks[bucket] = Math.max(peaks[bucket] ?? 0, sample);
  });
  return normalizedWaveform(peaks, bucketCount);
}

/** At most 30 minutes at 48 kHz are read for a waveform. */
export const maxAnalyzedFrames = 48_000 * 60 * 30;

/**
 * The waveform of sound that came (the Mac's `MediaWaveformAnalyzer.metadata`): the first channel's loudest sample in each of 36
 * parts, made `sqrt` of it between 0.05 and 1; an empty part is 0.08.
 */
export function analyzedWaveform(channel: ArrayLike<number>, count = waveformSampleCount): number[] {
  const frames = Math.min(channel.length, maxAnalyzedFrames);
  if (frames === 0 || count <= 0) return normalizedWaveform([], count);
  const peaks = Array.from({ length: count }, () => -1);
  for (let index = 0; index < frames; index += 1) {
    const bucket = Math.min(count - 1, Math.floor((index * count) / frames));
    const value = Math.abs(channel[index] ?? 0);
    if (value > (peaks[bucket] ?? 0)) peaks[bucket] = value;
  }
  return normalizedWaveform(
    peaks.map((peak) => (peak < 0 ? 0.08 : Math.min(1, Math.max(0.05, Math.sqrt(peak))))),
    count,
  );
}

/** The heights the bubble draws: the waveform made `count` heights, and quiet parts raised so that they show. */
export function waveformBars(samples: readonly (number | null)[], count = waveformSampleCount): number[] {
  if (count <= 0) return [];
  return normalizedWaveform(samples, count).map((sample) => {
    const bounded = Math.min(1, Math.max(0.05, sample));
    return Math.min(1, Math.max(0.05, bounded ** 0.45));
  });
}

/** The live strip: thin bars of a fixed width, as many as fit. */
export const liveStrip = { barWidth: 3, barSpacing: 2, maximumWindowSampleCount: 512 } as const;

export function liveBarCount(width: number): number {
  if (!Number.isFinite(width) || width <= 0) return 0;
  const pitch = liveStrip.barWidth + liveStrip.barSpacing;
  return Math.min(liveStrip.maximumWindowSampleCount, Math.max(0, Math.floor((width + liveStrip.barSpacing) / pitch)));
}

/** The newest levels that fit, oldest first. */
export function visibleLevels(window: readonly number[], barCount: number): number[] {
  if (barCount <= 0) return [];
  return window.slice(-barCount).map(clampedLevel);
}

/** Whether a bar is played: its place along the waveform is at most the progress. */
export const isPlayed = (index: number, count: number, progress: number) => index / Math.max(1, count - 1) <= progress;

// Playing

/** The rates a voice message can be played at, in the order the badge cycles through them. */
export const playbackRates = [1, 1.5, 2] as const;
export type PlaybackRate = (typeof playbackRates)[number];

/** The rate one press on the badge moves to, wrapping from the last back to the first. */
export function nextRate(rate: number): PlaybackRate {
  const index = playbackRates.indexOf(rate as PlaybackRate);
  return playbackRates[(index + 1) % playbackRates.length] ?? 1;
}

/** "1x", "1.5x", "2x": the number as the language writes it, the x as it is. */
export function rateLabel(rate: number, locale: string): string {
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1, minimumFractionDigits: 0 }).format(rate)}x`;
}

/**
 * "0:07", "10:00", "62:05": a recording's elapsed time, and a voice message's length (iOS's `AudioDurationLabel`). Minutes go on
 * past the hour; seconds are rounded down.
 */
export function clockLabel(seconds: number): string {
  const whole = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}
