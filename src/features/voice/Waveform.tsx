// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/VoiceMessageRecorder.swift (AudioWaveformView) and
// whitenoise-mac/whitenoise-mac/Views/VoiceRecordingWaveformView.swift (the live strip). The bars are the brand's gouge marks, one for each
// moment: what was played is cut wider.
// A sound's waveform with what was played of it, and the strip of a recording under way.
import { type CSSProperties, useLayoutEffect, useRef, useState } from "react";
import { gouge } from "../../ui/art/cut";
import { isPlayed, liveBarCount, visibleLevels, waveformBars, waveformSampleCount } from "./rules";

/** A mark's place in px, as wide as one that was played, and the gap after it (voice.css). */
const markWidth = 5;
const spacing = 2.5;

/** The gouge mark, stretched to whatever box it is on. */
export const markShape = `polygon(${gouge.map(([x, y]) => `${((x + 0.5) * 100).toFixed(1)}% ${((y + 0.5) * 100).toFixed(1)}%`).join(", ")})`;
const markHeight = (level: number) => `${Math.round(18 + Math.min(1, Math.max(0, level)) * 82)}%`;
const shape = { "--mark": markShape } as CSSProperties;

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

/** As many of the 36 marks as fit; all of them until the width is known. */
export const fittingBarCount = (width: number | null) =>
  width === null || width <= 0 ? waveformSampleCount : Math.min(waveformSampleCount, Math.max(1, Math.floor((width + spacing) / (markWidth + spacing))));

export function Waveform({ samples, progress }: { samples: readonly (number | null)[]; progress: number }) {
  const [ref, width] = useWidth<HTMLSpanElement>();
  // Squared: the heights were raised so that quiet parts show, and marks are seen when they are small.
  const bars = waveformBars(samples, fittingBarCount(width));
  return (
    <span ref={ref} className="voice-wave" style={shape} aria-hidden="true" data-testid="voice-wave">
      {bars.map((bar, index) => (
        // The bars do not move, so their place is their key.
        <span
          key={index}
          className={isPlayed(index, bars.length, progress) ? "voice-bar voice-bar-played" : "voice-bar"}
          style={{ height: markHeight(bar ** 2) }}
        />
      ))}
    </span>
  );
}

/** The newest levels of a recording, marks that fill from the left and then travel left. */
export function LiveWaveform({ levels }: { levels: readonly number[] }) {
  const [ref, width] = useWidth<HTMLSpanElement>();
  const shown = visibleLevels(levels, liveBarCount(width ?? 0));
  return (
    <span ref={ref} className="voice-live" style={shape} aria-hidden="true" data-testid="voice-live-wave">
      {shown.map((level, index) => (
        // Keyed by slot: the sound moves through the slots, nothing is animated.
        <span key={index} className="voice-live-bar" style={{ height: markHeight(level) }} />
      ))}
    </span>
  );
}
