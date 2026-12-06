// SPDX-License-Identifier: AGPL-3.0-only
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CallPhase } from "./machine";
import { appTone, playTone, type ToneContext, toneOf, tonePatterns, useCallSounds } from "./sounds";

/** An AudioContext that notes what was played. */
function fakeContext() {
  const played: { frequency: number; start: number; stop: number }[] = [];
  let now = 0;
  const context = {
    get currentTime() {
      return now;
    },
    destination: {} as AudioDestinationNode,
    closed: false,
    resumed: false,
    advance(seconds: number) {
      now += seconds;
    },
    played,
    createGain: () =>
      ({
        gain: { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() },
        connect: vi.fn(),
      }) as unknown as GainNode,
    createOscillator: () => {
      const note = { frequency: 0, start: 0, stop: 0 };
      return {
        frequency: {
          set value(hz: number) {
            note.frequency = hz;
          },
        },
        connect: vi.fn(),
        start: (at: number) => {
          note.start = at;
          played.push(note);
        },
        stop: (at: number) => void (note.stop = at),
      } as unknown as OscillatorNode;
    },
    resume: async () => void (context.resumed = true),
    close: async () => void (context.closed = true),
  };
  return context satisfies ToneContext;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the tone of each phase", () => {
  it("rings here while it rings here, and gives the ringback while it rings at the other end", () => {
    const phases: Record<CallPhase, string | null> = {
      idle: null,
      ringingIn: "ringtone",
      ringingOut: "ringback",
      connecting: null,
      connected: null,
      ended: null,
      missed: null,
      declined: null,
      failed: null,
    };
    for (const [phase, tone] of Object.entries(phases)) expect(toneOf(phase as CallPhase), phase).toBe(tone);
  });

  it("is the European ringback: 425 Hz, one second on, four off", () => {
    expect(tonePatterns.ringback).toMatchObject({ frequencies: [425], onMs: 1_000, offMs: 4_000 });
  });

  it("leaves the ringing of a call that rings here to a phone's system, and keeps the ringback (#1000)", () => {
    expect(appTone("ringingIn", true)).toBeNull();
    expect(appTone("ringingOut", true)).toBe("ringback");
    expect(appTone("connected", true)).toBeNull();
    // A computer has no system call screen: the app rings itself.
    expect(appTone("ringingIn", false)).toBe("ringtone");
    expect(appTone("ringingOut", false)).toBe("ringback");
  });
});

describe("playTone", () => {
  it("plays a burst at once and again every cycle, until stopped", () => {
    const context = fakeContext();
    const stop = playTone(tonePatterns.ringback, context);
    expect(context.resumed).toBe(true);
    expect(context.played).toEqual([{ frequency: 425, start: 0, stop: 1 }]);
    context.advance(5);
    vi.advanceTimersByTime(5_000);
    expect(context.played).toHaveLength(2);
    expect(context.played[1]).toEqual({ frequency: 425, start: 5, stop: 6 });
    stop();
    expect(context.closed).toBe(true);
    vi.advanceTimersByTime(20_000);
    expect(context.played).toHaveLength(2);
  });

  it("plays both tones of the ringtone together", () => {
    const context = fakeContext();
    playTone(tonePatterns.ringtone, context)();
    expect(context.played.map(({ frequency }) => frequency)).toEqual([440, 480]);
  });

  it("plays nothing where there is no Web Audio", () => {
    expect(() => playTone(tonePatterns.ringtone, null)()).not.toThrow();
  });
});

describe("useCallSounds", () => {
  it("rings while the phase rings, changes tone with it, and stops with the call", () => {
    const contexts: ReturnType<typeof fakeContext>[] = [];
    const create = () => {
      const context = fakeContext();
      contexts.push(context);
      return context;
    };
    const { rerender, unmount } = renderHook(({ phase }: { phase: CallPhase }) => useCallSounds(phase, create), {
      initialProps: { phase: "ringingOut" as CallPhase },
    });
    expect(contexts).toHaveLength(1);
    expect(contexts[0]?.played[0]?.frequency).toBe(425);
    rerender({ phase: "connecting" });
    expect(contexts[0]?.closed).toBe(true);
    expect(contexts).toHaveLength(1);
    rerender({ phase: "connected" });
    expect(contexts).toHaveLength(1);
    unmount();

    const incoming = renderHook(({ phase }: { phase: CallPhase }) => useCallSounds(phase, create), {
      initialProps: { phase: "ringingIn" as CallPhase },
    });
    expect(contexts[1]?.played.map(({ frequency }) => frequency)).toEqual([440, 480]);
    incoming.rerender({ phase: "declined" });
    expect(contexts[1]?.closed).toBe(true);
  });
});
