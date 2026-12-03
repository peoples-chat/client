// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageBubble.swift (MessageAudioAttachmentView:
// togglePlayback, loadAndPlay with AudioPlaybackLoadOutcome, stopPlayback) and ComposerBar.swift (ComposerAudioDraftInput).
// A press that is still loading when the sound is stopped never plays; a pause resumes the same sound. #955.
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type PlaybackOptions, usePlayback } from "./usePlayback";

/** Every `Audio` made, with its address and how often it was started. */
const made: FakeAudio[] = [];

class FakeAudio extends EventTarget {
  src = "";
  preload = "";
  currentTime = 0;
  duration = 4;
  playbackRate = 1;
  paused = true;
  plays = 0;
  constructor() {
    super();
    made.push(this);
  }
  play() {
    this.plays += 1;
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
  removeAttribute(name: string) {
    if (name === "src") this.src = "";
  }
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  made.length = 0;
  vi.stubGlobal("Audio", FakeAudio);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const settle = () => act(async () => {});

function rendered(options: Partial<PlaybackOptions> & Pick<PlaybackOptions, "load">) {
  return renderHook((props: PlaybackOptions) => usePlayback(props), { initialProps: { id: "a", duration: 4, ...options } });
}

describe("a press while the sound loads", () => {
  it("does not play when it was stopped before the load finished", async () => {
    const download = deferred<string | null>();
    const release = vi.fn();
    const { result } = rendered({ load: () => download.promise, release });
    act(() => result.current.toggle());
    expect(result.current.loading).toBe(true);

    act(() => result.current.stop());
    // A cancelled load is not a failure: the spinner stops and Play is offered again.
    expect(result.current.loading).toBe(false);
    await act(async () => download.resolve("blob:late"));

    expect(made.reduce((sum, audio) => sum + audio.plays, 0)).toBe(0);
    expect(result.current.playing).toBe(false);
    expect(result.current.failed).toBe(false);
    // What came too late is given back.
    expect(release).toHaveBeenCalledWith("blob:late");
  });

  it("does not play when the bubble went away before the load finished", async () => {
    const download = deferred<string | null>();
    const { result, unmount } = rendered({ load: () => download.promise });
    act(() => result.current.toggle());
    unmount();
    await act(async () => download.resolve("blob:late"));
    expect(made).toHaveLength(0);
  });

  it("does not play when another sound took its place before the load finished", async () => {
    const download = deferred<string | null>();
    const { result, rerender } = rendered({ load: () => download.promise });
    act(() => result.current.toggle());
    rerender({ id: "b", duration: 4, load: () => download.promise });
    await act(async () => download.resolve("blob:a"));
    expect(made).toHaveLength(0);
    expect(result.current.playing).toBe(false);
  });

  it("stopped while starting, pauses at once", async () => {
    const { result } = rendered({ load: async () => "blob:a" });
    const starting = deferred<void>();
    vi.spyOn(FakeAudio.prototype, "play").mockImplementation(function (this: FakeAudio) {
      this.plays += 1;
      this.paused = false;
      return starting.promise;
    });
    act(() => result.current.toggle());
    await settle();
    expect(made[0]?.plays).toBe(1);
    act(() => result.current.stop());
    await act(async () => starting.resolve());
    expect(made[0]?.paused).toBe(true);
    expect(result.current.playing).toBe(false);
  });

  it("plays when nothing stopped it", async () => {
    const { result } = rendered({ load: async () => "blob:a" });
    act(() => result.current.toggle());
    await settle();
    expect(result.current.playing).toBe(true);
    expect(made[0]?.plays).toBe(1);
  });
});

describe("the draft's voice note", () => {
  it("resumes where it was paused, without loading it again", async () => {
    let next = 0;
    const load = vi.fn(async () => `blob:${++next}`);
    const release = vi.fn();
    const { result, unmount } = rendered({ load, release });
    act(() => result.current.toggle());
    await settle();
    const [audio] = made;
    if (!audio) throw new Error("No audio");
    audio.currentTime = 1.5;
    act(() => result.current.toggle());
    expect(result.current.playing).toBe(false);

    act(() => result.current.toggle());
    await settle();
    expect(result.current.playing).toBe(true);
    expect(load).toHaveBeenCalledTimes(1);
    expect(made).toHaveLength(1);
    expect(audio.currentTime).toBe(1.5);
    expect(release).not.toHaveBeenCalled();

    // Its one address is given back when it goes.
    unmount();
    expect(release).toHaveBeenCalledExactlyOnceWith("blob:1");
  });

  it("after a failure loads again, and gives back the address it replaced", async () => {
    let next = 0;
    const load = vi.fn(async () => `blob:${++next}`);
    const release = vi.fn();
    const { result } = rendered({ load, release });
    const play = vi.spyOn(FakeAudio.prototype, "play").mockRejectedValueOnce(new Error("NotSupportedError"));
    act(() => result.current.toggle());
    await settle();
    expect(result.current.failed).toBe(true);

    play.mockRestore();
    act(() => result.current.toggle());
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    expect(result.current.playing).toBe(true);
    expect(result.current.failed).toBe(false);
    expect(release).toHaveBeenCalledExactlyOnceWith("blob:1");
  });
});
