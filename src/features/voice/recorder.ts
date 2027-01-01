// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/VoiceMessageRecorder.swift (VoiceMessageRecorder,
// RecordingState, Failure) and whitenoise-mac/whitenoise-mac/Core/Media/VoiceRecordingLevelMeter.swift (the live levels)
// Recording a voice message: the hold, the lock, cancelling, and the levels the strip draws. The microphone is given, so that
// tests and the browser build can use one of their own.
import {
  amplitude,
  barsOwed,
  holdGesture,
  levelMeter,
  liveStrip,
  maxDurationSeconds,
  shouldCancel,
  shouldLock,
  smoothed,
  type Translation,
} from "./rules";

/** One recording under way. */
export interface Take {
  /** The recorder's own clock: how much sound it has. */
  seconds(): number;
  /** The level just now, in decibels of full scale. */
  level(): { average: number; peak: number };
  /** Ends it: the recording, or null when there is none. */
  stop(): Promise<Blob | null>;
  /** Ends it and throws it away. */
  discard(): void;
}

export interface Microphone {
  /** Asks for the microphone and starts recording, at `bitsPerSecond` when it is known. Throws a `RecordingFailure`. */
  start(bitsPerSecond: number | null): Promise<Take>;
}

export type FailureReason = "permissionDenied" | "startFailed";

export class RecordingFailure extends Error {
  constructor(readonly reason: FailureReason) {
    super(reason);
  }
}

export interface VoiceRecording {
  blob: Blob;
  /** What the recorder made, such as `audio/mp4`. */
  mediaType: string;
  durationSeconds: number;
  /** The levels measured as it went, one each 40 ms: the core makes its waveform of them. */
  levels: number[];
}

export type RecordingPhase = { type: "idle" } | { type: "pressing" } | { type: "recording"; locked: boolean };

export interface RecorderState {
  phase: RecordingPhase;
  durationSeconds: number;
  /** The newest levels, oldest first, for the live strip. */
  levels: readonly number[];
  /** The latest level, 0 to 1, for the ring around the bubble. */
  level: number;
  /** How far the finger moved since the hold began. */
  drag: Translation;
}

export interface Clock {
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(run: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

const systemClock: Clock = {
  setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as number),
  setInterval: (run, ms) => globalThis.setInterval(run, ms),
  clearInterval: (handle) => globalThis.clearInterval(handle as number),
};

export interface RecorderOptions {
  microphone: Microphone;
  /** How many bits a second to record at, as the core says for the saved quality; null for the web view's own rate. */
  bitsPerSecond?: () => Promise<number | null>;
  /** What the recorder writes, as a `MediaRecorder` says it. */
  mediaType?: () => string;
  clock?: Clock;
}

const meterIntervalMs = levelMeter.sampleIntervalSeconds * 1000;

const idle: RecorderState = {
  phase: { type: "idle" },
  durationSeconds: 0,
  levels: [],
  level: 0,
  drag: { x: 0, y: 0 },
};

export function createRecorder({
  microphone,
  bitsPerSecond = async () => null,
  mediaType = () => "audio/mp4",
  clock = systemClock,
}: RecorderOptions) {
  let state = idle;
  const listeners = new Set<() => void>();
  let take: Take | null = null;
  let holdTimer: unknown = null;
  let meterTimer: unknown = null;
  /** Each attempt has its own number; what an older one finishes late is thrown away. */
  let attempt = 0;
  let history: number[] = [];
  let previous: number | null = null;
  let onLimitReached: ((recording: VoiceRecording) => void) | null = null;

  function set(change: Partial<RecorderState>) {
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener();
  }

  const active = () => state.phase.type !== "idle";
  const locked = () => state.phase.type === "recording" && state.phase.locked;

  function stopTimers() {
    if (holdTimer !== null) clock.clearTimeout(holdTimer);
    if (meterTimer !== null) clock.clearInterval(meterTimer);
    holdTimer = null;
    meterTimer = null;
  }

  /** Back to the start; the take, if any, is thrown away. */
  function reset() {
    attempt += 1;
    stopTimers();
    take?.discard();
    take = null;
    history = [];
    previous = null;
    onLimitReached = null;
    set(idle);
  }

  async function start(own: number, onError: (failure: RecordingFailure) => void) {
    let started: Take;
    try {
      // Without an answer it records at the web view's own rate.
      started = await microphone.start(await bitsPerSecond().catch(() => null));
    } catch (error) {
      if (own !== attempt) return;
      reset();
      onError(error instanceof RecordingFailure ? error : new RecordingFailure("startFailed"));
      return;
    }
    // A release that came meanwhile ended this attempt: the microphone must not stay on behind it.
    if (own !== attempt || state.phase.type !== "pressing") {
      started.discard();
      return;
    }
    take = started;
    set({ phase: { type: "recording", locked: shouldLock(state.drag) } });
    meterTimer = clock.setInterval(meter, meterIntervalMs);
  }

  function meter() {
    if (!take) return;
    const seconds = Math.min(take.seconds(), maxDurationSeconds);
    const { average, peak } = take.level();
    const target = amplitude(average, peak);
    const owed = Math.max(1, barsOwed(seconds, history.length, liveStrip.maximumWindowSampleCount));
    const added: number[] = [];
    for (let index = 0; index < owed; index += 1) {
      previous = smoothed(target, previous);
      added.push(previous);
    }
    if (history.length + added.length <= levelMeter.maximumHistorySampleCount) history.push(...added);
    const levels = [...state.levels, ...added].slice(-liveStrip.maximumWindowSampleCount);
    set({ durationSeconds: seconds, levels, level: previous ?? 0 });
    if (take.seconds() >= maxDurationSeconds) {
      const handler = onLimitReached;
      void finish().then((recording) => recording && handler?.(recording));
    }
  }

  async function finish(): Promise<VoiceRecording | null> {
    const ending = take;
    if (!ending) {
      reset();
      return null;
    }
    const durationSeconds = Math.min(Math.max(state.durationSeconds, ending.seconds()), maxDurationSeconds);
    // Kept: reset starts another history.
    const levels = history;
    const type = mediaType();
    // It is ours now: reset must not throw it away.
    take = null;
    reset();
    const blob = await ending.stop();
    if (!blob || blob.size === 0) return null;
    return { blob, mediaType: blob.type.startsWith("audio/") ? blob.type : type, durationSeconds, levels };
  }

  return {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** The finger is down. After a moment it records; a release before that records nothing. */
    beginPress(onError: (failure: RecordingFailure) => void, limitReached: (recording: VoiceRecording) => void = () => {}) {
      if (active()) return;
      attempt += 1;
      const own = attempt;
      onLimitReached = limitReached;
      history = [];
      previous = null;
      set({ ...idle, phase: { type: "pressing" } });
      holdTimer = clock.setTimeout(() => {
        holdTimer = null;
        if (own === attempt && state.phase.type === "pressing") void start(own, onError);
      }, holdGesture.holdDelayMs);
    },

    /** The finger moved: far enough left cancels, far enough up locks. */
    updateDrag(translation: Translation) {
      if (!active()) return;
      set({ drag: translation });
      if (shouldCancel(translation) && !locked()) {
        reset();
        return;
      }
      if (shouldLock(translation) && state.phase.type === "recording" && !state.phase.locked) {
        set({ phase: { type: "recording", locked: true } });
      }
    },

    /** The finger is up: an unlocked recording is finished, a locked one goes on. */
    async endPress(): Promise<VoiceRecording | null> {
      if (holdTimer !== null) clock.clearTimeout(holdTimer);
      holdTimer = null;
      switch (state.phase.type) {
        case "idle":
          return null;
        case "pressing":
          reset();
          return null;
        case "recording":
          if (state.phase.locked) {
            set({ drag: { x: 0, y: 0 } });
            return null;
          }
          return finish();
      }
    },

    /** Starts a recording that is locked at once: a click or a key, where nothing is held. */
    beginLocked(onError: (failure: RecordingFailure) => void, limitReached: (recording: VoiceRecording) => void = () => {}) {
      if (active()) return;
      attempt += 1;
      const own = attempt;
      onLimitReached = limitReached;
      history = [];
      previous = null;
      set({ ...idle, phase: { type: "pressing" }, drag: { x: 0, y: -Infinity } });
      void start(own, onError).then(() => {
        if (own === attempt) set({ drag: { x: 0, y: 0 } });
      });
    },

    /** Ends a locked recording, to be sent. */
    async stopLocked(): Promise<VoiceRecording | null> {
      if (!locked()) return null;
      return finish();
    },

    /** Throws the recording away. */
    cancel() {
      reset();
    },

    /** Ends whatever is under way, to be kept: when the app goes away, for one. */
    async finishIfActive(): Promise<VoiceRecording | null> {
      if (holdTimer !== null) clock.clearTimeout(holdTimer);
      holdTimer = null;
      if (state.phase.type === "recording") return finish();
      if (active()) reset();
      return null;
    },

    cancelIfActive() {
      if (active()) reset();
    },
  };
}

export type Recorder = ReturnType<typeof createRecorder>;
