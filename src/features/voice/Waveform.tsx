// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/VoiceMessageRecorder.swift (AudioWaveformView) and
// whitenoise-mac/whitenoise-mac/Views/VoiceRecordingWaveformView.swift (the live strip). Bars after m-voice-record.
// A sound's waveform with what was played of it, and the strip of a recording under way.
import { useLayoutEffect, useRef, useState } from "react";
import { isPlayed, liveBarCount, visibleLevels, waveformBars, waveformSampleCount } from "./rules";

const spacing = 2;

/** The width of an element, as it changes. */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    setWidth(element.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/** As many of the 36 bars as fit, at least 4 px a bar with its gap; all of them until the width is known. */
export const fittingBarCount = (width: number | null) =>
  width === null || width <= 0 ? waveformSampleCount : Math.min(waveformSampleCount, Math.max(1, Math.floor((width + spacing) / 4)));

export function Waveform({ samples, progress }: { samples: readonly (number | null)[]; progress: number }) {
  const [ref, width] = useWidth<HTMLSpanElement>();
  const bars = waveformBars(samples, fittingBarCount(width));
  return (
    <span ref={ref} className="voice-wave" aria-hidden="true" data-testid="voice-wave">
      {bars.map((bar, index) => (
        // The bars do not move, so their place is their key.
        <span
          key={index}
          className={isPlayed(index, bars.length, progress) ? "voice-bar voice-bar-played" : "voice-bar"}
          style={{ height: `max(4px, ${Math.round(Math.max(0.08, bar) * 100)}%)` }}
        />
      ))}
    </span>
  );
}

/** The newest levels of a recording, thin bars that fill from the left and then travel left. */
export function LiveWaveform({ levels }: { levels: readonly number[] }) {
  const [ref, width] = useWidth<HTMLSpanElement>();
  const shown = visibleLevels(levels, liveBarCount(width ?? 0));
  return (
    <span ref={ref} className="voice-live" aria-hidden="true" data-testid="voice-live-wave">
      {shown.map((level, index) => (
        // Keyed by slot: the sound moves through the slots, nothing is animated.
        <span key={index} className="voice-live-bar" style={{ height: `max(3px, ${Math.round(level * 100)}%)` }} />
      ))}
    </span>
  );
}
