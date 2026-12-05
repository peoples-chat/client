// SPDX-License-Identifier: AGPL-3.0-only
// What a screen reader gets from the recording status (whitenoise-ios/whitenoise-ios/Conversation/HoldToRecordChrome.swift,
// ComposerVoiceRecordingStatus: "Recording, %@"): "Recording" said once, and the time as a timer that is not live.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RecordingStatus } from "./Recording";
import type { RecorderState } from "./recorder";

afterEach(cleanup);

const state = (durationSeconds: number): RecorderState => ({
  phase: { type: "recording", locked: true },
  durationSeconds,
  levels: [0.2, 0.5],
  level: 0.5,
  drag: { x: 0, y: 0 },
});

describe("the recording status", () => {
  it("says Recording once, and keeps the running time out of the live region", () => {
    const { rerender } = render(<RecordingStatus state={state(1)} held={false} />);
    const live = screen.getByRole("status");
    expect(live.textContent).toBe("Recording");
    const timer = screen.getByRole("timer");
    expect(timer.getAttribute("aria-label")).toBe("Recording, 0:01");
    expect(timer.getAttribute("aria-live")).toBeNull();
    expect(live.contains(timer)).toBe(false);

    rerender(<RecordingStatus state={state(7)} held={false} />);
    // The same live element, with the same words: nothing new to announce.
    expect(screen.getByRole("status")).toBe(live);
    expect(live.textContent).toBe("Recording");
    expect(screen.getByRole("timer").getAttribute("aria-label")).toBe("Recording, 0:07");
    expect(screen.getByTestId("voice-status").getAttribute("aria-label")).toBeNull();
  });
});
