// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests (HoldGesturePolicy, VoiceRecordingWaveformAccumulator,
// AudioWaveformPresentation) and whitenoise-mac/whitenoise-macTests (AudioPlaybackSpeed, VoiceRecordingLevelMeter,
// VoiceRecordingWaveform)
import { describe, expect, test } from "vitest";
import {
  amplitude,
  analyzedWaveform,
  barsOwed,
  cancelProgress,
  clampedLevel,
  clockLabel,
  decibelsOf,
  haloScale,
  holdGesture,
  isPlayed,
  liveBarCount,
  lockProgress,
  maxDurationSeconds,
  nextRate,
  normalizedWaveform,
  persistedSamples,
  playbackRates,
  rateLabel,
  shouldCancel,
  shouldLock,
  smoothed,
  thumbOffset,
  visibleLevels,
  waveformBars,
} from "./rules";

describe("the hold", () => {
  test("locks 78 px up and cancels 90 px left, after a hold of 260 ms", () => {
    expect(holdGesture).toEqual({ lockTranslationY: -78, cancelTranslationX: -90, holdDelayMs: 260 });
    expect(shouldLock({ x: 0, y: -77 })).toBe(false);
    expect(shouldLock({ x: 0, y: -78 })).toBe(true);
    expect(shouldCancel({ x: -89, y: 0 })).toBe(false);
    expect(shouldCancel({ x: -90, y: 0 })).toBe(true);
  });

  test("says how far toward the lock and toward cancelling, from 0 to 1", () => {
    expect(lockProgress({ x: 0, y: 20 })).toBe(0);
    expect(lockProgress({ x: 0, y: -39 })).toBe(0.5);
    expect(lockProgress({ x: 0, y: -200 })).toBe(1);
    expect(cancelProgress({ x: -45, y: 0 })).toBe(0.5);
    expect(cancelProgress({ x: 30, y: 0 })).toBe(0);
  });

  test("moves the bubble only left and up, no further than cancel and lock", () => {
    expect(thumbOffset({ x: 40, y: 30 })).toEqual({ x: 0, y: 0 });
    expect(thumbOffset({ x: -300, y: -300 })).toEqual({ x: -90, y: -78 });
    expect(thumbOffset({ x: -10, y: -20 })).toEqual({ x: -10, y: -20 });
  });

  test("ends a recording at ten minutes", () => {
    expect(maxDurationSeconds).toBe(600);
  });

  test("grows the ring with the level", () => {
    expect(haloScale(0)).toBeCloseTo(1.08);
    expect(haloScale(1)).toBeCloseTo(1.4);
    expect(haloScale(7)).toBeCloseTo(1.4);
  });
});

describe("the level meter", () => {
  test("spans -52 to -8 dB, with a sliver for silence", () => {
    expect(amplitude(-160, -160)).toBeCloseTo(0.06);
    expect(amplitude(0, 0)).toBe(1);
    expect(amplitude(-30, -30)).toBeCloseTo(0.06 + 0.94 * 0.5);
    expect(amplitude(Number.NaN, Number.NaN)).toBeCloseTo(0.06);
    expect(clampedLevel(Number.POSITIVE_INFINITY)).toBe(0.06);
  });

  test("rises fast and falls slowly, and starts where the level is", () => {
    expect(smoothed(0.8, null)).toBe(0.8);
    const up = smoothed(1, 0.2) - 0.2;
    const down = 1 - smoothed(0.2, 1);
    expect(up).toBeGreaterThan(down);
  });

  test("draws one bar per 40 ms of sound", () => {
    expect(barsOwed(1, 0, 512)).toBe(25);
    expect(barsOwed(1, 20, 512)).toBe(5);
    expect(barsOwed(100, 0, 512)).toBe(512);
    expect(barsOwed(-1, 0, 512)).toBe(0);
  });

  test("reads decibels from samples", () => {
    expect(decibelsOf(new Float32Array([1, -1, 1, -1]))).toEqual({ average: 0, peak: 0 });
    expect(decibelsOf(new Float32Array(8)).average).toBe(-160);
  });
});

describe("waveforms", () => {
  test("are 36 heights between 0.05 and 1, and a standing shape when nothing is known", () => {
    expect(normalizedWaveform([])).toHaveLength(36);
    expect(normalizedWaveform([2, -1, null, 0.5], 3)).toEqual([1, 0.05, 0.5]);
    expect(normalizedWaveform([0.4, 0.8], 4)).toEqual([0.4, 0.4, 0.8, 0.8]);
    expect(normalizedWaveform([])[0]).toBeCloseTo(0.24);
    const long = Array.from({ length: 72 }, (_, index) => (index % 2 === 0 ? 0.2 : 0.6));
    expect(normalizedWaveform(long).every((value) => Math.abs(value - 0.4) < 1e-9)).toBe(true);
  });

  test("of a recording keep the loudest moment of each part", () => {
    const samples = Array.from({ length: 360 }, (_, index) => (index % 10 === 0 ? 0.9 : 0.1));
    expect(persistedSamples(samples)).toEqual(Array.from({ length: 36 }, () => 0.9));
    expect(persistedSamples([0.5, 0.5])).toHaveLength(36);
  });

  test("of sound that came are the first channel's loudest sample in each part, made its square root", () => {
    const channel = new Float32Array(3600);
    channel.forEach((_, index) => (channel[index] = index < 1800 ? 0.25 : -0.81));
    const samples = analyzedWaveform(channel);
    expect(samples).toHaveLength(36);
    expect(samples[0]).toBeCloseTo(0.5);
    expect(samples[35]).toBeCloseTo(0.9);
    expect(analyzedWaveform(new Float32Array(0))).toEqual(normalizedWaveform([]));
    // Ten frames over 36 parts: silence is 0.05, a part with none 0.08.
    expect(analyzedWaveform(new Float32Array(10)).slice(0, 3)).toEqual([0.05, 0.08, 0.08]);
  });

  test("raise the quiet parts in the bubble", () => {
    const [bar] = waveformBars([0.25, 0.25, 0.25], 1);
    expect(bar).toBeCloseTo(0.25 ** 0.45);
    expect(waveformBars([], 0)).toEqual([]);
  });

  test("of the live strip have thin bars, as many as fit, newest last", () => {
    expect(liveBarCount(0)).toBe(0);
    expect(liveBarCount(98)).toBe(20);
    expect(liveBarCount(100_000)).toBe(512);
    expect(visibleLevels([0.1, 0.5, 0.9], 2)).toEqual([0.5, 0.9]);
    expect(visibleLevels([0, 2], 5)).toEqual([0.06, 1]);
  });

  test("are played up to the progress", () => {
    expect(isPlayed(0, 36, 0)).toBe(true);
    expect(isPlayed(18, 36, 0.5)).toBe(false);
    expect(isPlayed(17, 36, 0.5)).toBe(true);
    expect(isPlayed(35, 36, 1)).toBe(true);
  });
});

describe("playing", () => {
  test("cycles 1x, 1.5x, 2x and back", () => {
    expect(playbackRates).toEqual([1, 1.5, 2]);
    expect(nextRate(1)).toBe(1.5);
    expect(nextRate(1.5)).toBe(2);
    expect(nextRate(2)).toBe(1);
    expect(nextRate(3)).toBe(1);
  });

  test("writes the rate as the language does, with the x as it is", () => {
    expect(rateLabel(1, "en")).toBe("1x");
    expect(rateLabel(1.5, "en")).toBe("1.5x");
    expect(rateLabel(1.5, "de")).toBe("1,5x");
    expect(rateLabel(2, "de")).toBe("2x");
  });

  test("writes times as minutes and seconds, the minutes going on past the hour", () => {
    expect(clockLabel(0)).toBe("0:00");
    expect(clockLabel(7.9)).toBe("0:07");
    expect(clockLabel(65)).toBe("1:05");
    expect(clockLabel(600)).toBe("10:00");
    expect(clockLabel(3725)).toBe("62:05");
    expect(clockLabel(-3)).toBe("0:00");
    expect(clockLabel(Number.NaN)).toBe("0:00");
  });
});
