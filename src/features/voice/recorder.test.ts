// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: the cases of whitenoise-ios/whitenoise-iosTests/VoiceMessageRecorderTests.swift (the hold, the lock,
// cancelling, the limit, a release while the microphone starts) and whitenoise-mac's VoiceRecordingLevelMeter (the levels)
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fakeMicrophone } from "./fixtures";
import { createRecorder, type Microphone, RecordingFailure, type Take } from "./recorder";

const pass = (milliseconds = 0) => vi.advanceTimersByTimeAsync(milliseconds);
const now = () => Date.now() / 1000;

beforeEach(() => void vi.useFakeTimers({ now: new Date("2026-03-02T09:30:00Z") }));
afterEach(() => vi.useRealTimers());

function setup(microphone = fakeMicrophone({ now }), bitsPerSecond?: () => Promise<number | null>) {
  const recorder = createRecorder({ microphone, bitsPerSecond, mediaType: () => "audio/mp4" });
  const errors: RecordingFailure[] = [];
  const limits: unknown[] = [];
  const begin = () =>
    recorder.beginPress(
      (failure) => errors.push(failure),
      (recording) => limits.push(recording),
    );
  return { recorder, microphone, errors, limits, begin, phase: () => recorder.state().phase };
}

describe("the hold", () => {
  test("records only after 260 ms; a release before that records nothing", async () => {
    const { recorder, microphone, begin, phase } = setup();
    begin();
    expect(phase()).toEqual({ type: "pressing" });
    await pass(259);
    expect(microphone.started).toBe(0);
    expect(await recorder.endPress()).toBeNull();
    await pass(500);
    expect(microphone.started).toBe(0);
    expect(phase()).toEqual({ type: "idle" });
  });

  test("records after the hold, and the release finishes it with its length and its levels", async () => {
    const { recorder, microphone, begin, phase } = setup();
    begin();
    await pass(260);
    expect(phase()).toEqual({ type: "recording", locked: false });
    await pass(2000);
    expect(recorder.state().durationSeconds).toBeCloseTo(2, 0);
    expect(recorder.state().levels.length).toBeGreaterThan(40);
    const recording = await recorder.endPress();
    expect(recording?.durationSeconds).toBeGreaterThanOrEqual(2);
    // One level each 40 ms: the core makes the waveform of them.
    expect(recording?.levels.length).toBeGreaterThanOrEqual(50);
    expect(recording?.levels.every((level) => level >= 0.06 && level <= 1)).toBe(true);
    expect(recording?.blob.size).toBeGreaterThan(44);
    expect(recording?.mediaType).toBe("audio/wav");
    expect(phase()).toEqual({ type: "idle" });
    expect(microphone.live).toBe(0);
  });

  test("records at the rate the core says, or at the web view's own when it does not answer", async () => {
    const asked = setup(fakeMicrophone({ now }), async () => 96_000);
    asked.begin();
    await pass(260);
    expect(asked.microphone.bitsPerSecond).toBe(96_000);
    await asked.recorder.endPress();

    const unanswered = setup(fakeMicrophone({ now }), () => Promise.reject(new Error("gone")));
    unanswered.begin();
    await pass(260);
    expect(unanswered.phase().type).toBe("recording");
    expect(unanswered.microphone.bitsPerSecond).toBeNull();
    await unanswered.recorder.endPress();
  });

  test("a slide 90 px to the left throws it away, also before it records", async () => {
    const { recorder, microphone, begin, phase } = setup();
    begin();
    await pass(500);
    recorder.updateDrag({ x: -89, y: 0 });
    expect(phase().type).toBe("recording");
    recorder.updateDrag({ x: -90, y: 0 });
    expect(phase()).toEqual({ type: "idle" });
    expect(microphone).toMatchObject({ discarded: 1, live: 0 });
    expect(await recorder.endPress()).toBeNull();

    begin();
    recorder.updateDrag({ x: -120, y: 0 });
    expect(phase()).toEqual({ type: "idle" });
    await pass(500);
    expect(microphone.started).toBe(1);
  });

  test("a slide 78 px up locks it: the release goes on recording, and only stop or cancel ends it", async () => {
    const { recorder, microphone, begin, phase } = setup();
    begin();
    await pass(300);
    recorder.updateDrag({ x: 0, y: -78 });
    expect(phase()).toEqual({ type: "recording", locked: true });
    expect(await recorder.endPress()).toBeNull();
    expect(phase()).toEqual({ type: "recording", locked: true });
    // Locked, a slide to the left no longer cancels.
    recorder.updateDrag({ x: -200, y: 0 });
    expect(phase().type).toBe("recording");
    await pass(1000);
    const recording = await recorder.stopLocked();
    expect(recording?.durationSeconds).toBeGreaterThan(1);
    expect(microphone.live).toBe(0);
  });

  test("starts locked when the finger is already past the lock as recording begins", async () => {
    const { recorder, begin, phase } = setup();
    begin();
    recorder.updateDrag({ x: 0, y: -100 });
    await pass(300);
    expect(phase()).toEqual({ type: "recording", locked: true });
  });

  test("cancel throws a recording away", async () => {
    const { recorder, microphone, begin, phase } = setup();
    begin();
    await pass(1000);
    recorder.cancel();
    expect(phase()).toEqual({ type: "idle" });
    expect(microphone).toMatchObject({ discarded: 1, live: 0 });
  });
});

describe("a recording that needs no hold", () => {
  test("is locked from the start", async () => {
    const { recorder } = setup();
    recorder.beginLocked(() => {});
    await pass(0);
    expect(recorder.state().phase).toEqual({ type: "recording", locked: true });
    expect(recorder.state().drag).toEqual({ x: 0, y: 0 });
  });
});

describe("the limit", () => {
  test("finishes a recording at ten minutes and hands it over", async () => {
    const { limits, begin, phase } = setup();
    begin();
    await pass(260);
    await pass(600_000);
    expect(limits).toHaveLength(1);
    expect((limits[0] as { durationSeconds: number }).durationSeconds).toBe(600);
    expect(phase()).toEqual({ type: "idle" });
  });
});

describe("failures", () => {
  test("say that the microphone is not allowed, or could not start, and leave nothing behind", async () => {
    for (const reason of ["permissionDenied", "startFailed"] as const) {
      const { errors, begin, phase } = setup(fakeMicrophone({ failure: reason, now }));
      begin();
      await pass(300);
      expect(errors.map((error) => error.reason)).toEqual([reason]);
      expect(phase()).toEqual({ type: "idle" });
    }
  });

  test("a release while the microphone starts turns it off again", async () => {
    let resolve: (take: Take) => void = () => {};
    const discard = vi.fn();
    const slow: Microphone = { start: () => new Promise((done) => (resolve = done)) };
    const { recorder, begin, phase } = setup(slow as ReturnType<typeof fakeMicrophone>);
    begin();
    await pass(300);
    expect(await recorder.endPress()).toBeNull();
    resolve({ seconds: () => 0, level: () => ({ average: -160, peak: -160 }), stop: async () => null, discard });
    await pass(0);
    expect(discard).toHaveBeenCalledOnce();
    expect(phase()).toEqual({ type: "idle" });
  });

  test("anything else thrown is a start that failed", async () => {
    const { errors, begin } = setup({ start: () => Promise.reject(new Error("no")) } as unknown as ReturnType<typeof fakeMicrophone>);
    begin();
    await pass(300);
    expect(errors[0]).toBeInstanceOf(RecordingFailure);
    expect(errors[0]?.reason).toBe("startFailed");
  });
});

describe("going away", () => {
  test("finishIfActive keeps a recording and drops a press; cancelIfActive drops both", async () => {
    const { recorder, microphone, begin } = setup();
    begin();
    expect(await recorder.finishIfActive()).toBeNull();
    begin();
    await pass(1000);
    expect(await recorder.finishIfActive()).not.toBeNull();
    begin();
    await pass(1000);
    recorder.cancelIfActive();
    expect(microphone).toMatchObject({ started: 2, discarded: 1, live: 0 });
  });
});
