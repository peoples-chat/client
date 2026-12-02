// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageBubble.swift (MessageAudioAttachmentView:
// togglePlayback, playLoadedAudio, cycleSpeed, the progress task, stopPlayback) and ComposerBar.swift (ComposerAudioDraftInput)
// Playing one sound: play and pause, the progress, its rate, and the start again once it ended.
import { useCallback, useEffect, useRef, useState } from "react";
import { nextRate, type PlaybackRate } from "./rules";

/** How often the progress is read, as White Noise polls its player. */
export const progressPollMs = 120;

export interface Playback {
  playing: boolean;
  /** 0 to 1. */
  progress: number;
  /** As the sound says, once it is loaded; else what was given. */
  duration: number | null;
  rate: PlaybackRate;
  /** The sound is fetched before it plays. */
  loading: boolean;
  failed: boolean;
  toggle: () => void;
  cycleRate: () => void;
  /** Pauses where it is, as leaving the screen does. */
  stop: () => void;
}

export interface PlaybackOptions {
  /** The address of the sound; fetched on the first press. Null: it could not be had. */
  load: () => Promise<string | null>;
  /** What is known before the sound is loaded. */
  duration: number | null;
  /** Changes when something else is in its place. */
  id: string;
}

export function usePlayback({ load, duration: given, id }: PlaybackOptions): Playback {
  const audio = useRef<HTMLAudioElement | null>(null);
  const loaded = useRef<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState<number | null>(given);
  const [rate, setRate] = useState<PlaybackRate>(1);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const rateRef = useRef<PlaybackRate>(1);
  const mounted = useRef(true);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (given !== null) setDuration((known) => known ?? given);
  }, [given]);

  const stopPolling = () => {
    if (poll.current !== null) clearInterval(poll.current);
    poll.current = null;
  };

  const lengthOf = (element: HTMLAudioElement) =>
    Number.isFinite(element.duration) && element.duration > 0 ? element.duration : null;

  const stop = useCallback(() => {
    stopPolling();
    audio.current?.pause();
    if (mounted.current) setPlaying(false);
  }, []);

  // Something else in its place starts from nothing; leaving stops it.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stopPolling();
      audio.current?.pause();
      audio.current?.removeAttribute("src");
      audio.current = null;
      loaded.current = null;
    };
  }, [id]);

  const watch = (element: HTMLAudioElement) => {
    stopPolling();
    poll.current = setInterval(() => {
      if (!mounted.current) return;
      const length = lengthOf(element) ?? duration;
      if (length) setProgress(Math.min(1, Math.max(0, element.currentTime / length)));
    }, progressPollMs);
  };

  const elementFor = (url: string) => {
    if (audio.current && loaded.current === url) return audio.current;
    audio.current?.pause();
    const element = new Audio();
    element.preload = "auto";
    element.src = url;
    element.addEventListener("loadedmetadata", () => {
      const length = lengthOf(element);
      if (length !== null && mounted.current) setDuration(length);
    });
    // At its end it starts from the beginning again.
    element.addEventListener("ended", () => {
      stopPolling();
      element.currentTime = 0;
      if (!mounted.current) return;
      setPlaying(false);
      setProgress(0);
    });
    audio.current = element;
    loaded.current = url;
    return element;
  };

  const play = async () => {
    setLoading(true);
    setFailed(false);
    let url: string | null = null;
    try {
      url = await load();
    } catch {
      url = null;
    }
    if (!mounted.current) return;
    if (url === null) {
      setLoading(false);
      setFailed(true);
      return;
    }
    const element = elementFor(url);
    const length = lengthOf(element);
    if (length !== null && element.currentTime >= length) element.currentTime = 0;
    element.playbackRate = rateRef.current;
    try {
      await element.play();
    } catch {
      if (!mounted.current) return;
      setLoading(false);
      setFailed(true);
      return;
    }
    if (!mounted.current) {
      element.pause();
      return;
    }
    element.playbackRate = rateRef.current;
    setLoading(false);
    setPlaying(true);
    watch(element);
  };

  return {
    playing,
    progress,
    duration,
    rate,
    loading,
    failed,
    toggle() {
      if (loading) return;
      if (playing) stop();
      else void play();
    },
    cycleRate() {
      const next = nextRate(rateRef.current);
      rateRef.current = next;
      setRate(next);
      if (audio.current) audio.current.playbackRate = next;
    },
    stop,
  };
}
