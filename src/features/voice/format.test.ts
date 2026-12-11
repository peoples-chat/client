// SPDX-License-Identifier: AGPL-3.0-only
// #420: what a recording really holds, read from recordings Chrome 158 and WebKit 27.2 made on a Mac
// (scripts/voice-formats.ts, docs/voice-formats.md).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { audioFormatOf, describeAudioFormat, isAacInMp4, preferredTypes } from "./format";

const recording = (name: string) => new Uint8Array(readFileSync(join(__dirname, "recordings", name)));

describe("audioFormatOf", () => {
  it("reads AAC-LC in MP4 from Chrome when it is asked for mp4a.40.2", () => {
    const format = audioFormatOf(recording("chrome-aac.mp4"));
    expect(format).toEqual({ container: "mp4", codec: "aac-lc", sampleRate: 48_000, channels: 2 });
    expect(isAacInMp4(format)).toBe(true);
  });

  it("finds the Opus Chrome puts in an MP4 when it is asked for plain audio/mp4", () => {
    const format = audioFormatOf(recording("chrome-opus.mp4"));
    expect(format).toEqual({ container: "mp4", codec: "opus", sampleRate: 48_000, channels: 2 });
    expect(isAacInMp4(format)).toBe(false);
  });

  it("reads AAC-LC in MP4 from WebKit", () => {
    const format = audioFormatOf(recording("webkit-aac.mp4"));
    expect(format).toEqual({ container: "mp4", codec: "aac-lc", sampleRate: 48_000, channels: 2 });
    expect(isAacInMp4(format)).toBe(true);
  });

  it.each(["chrome-opus.webm", "webkit-opus.webm"])("reads Opus in WebM from %s", (name) => {
    const format = audioFormatOf(recording(name));
    expect(format).toEqual({ container: "webm", codec: "opus", sampleRate: 48_000, channels: 2 });
    expect(isAacInMp4(format)).toBe(false);
  });

  it("reads Opus in Ogg", () => {
    // A first page: "OggS", then the Opus head (version 1, one channel, pre-skip 312, 48 kHz).
    const page = new Uint8Array(28 + 19);
    page.set([..."OggS"].map((char) => char.charCodeAt(0)), 0);
    page.set([..."OpusHead"].map((char) => char.charCodeAt(0)), 28);
    page.set([1, 1, 0x38, 0x01, 0x80, 0xbb, 0, 0], 36);
    expect(audioFormatOf(page)).toEqual({ container: "ogg", codec: "opus", sampleRate: 48_000, channels: 1 });
  });

  it("says unknown for what is no recording", () => {
    expect(audioFormatOf(new TextEncoder().encode("hello"))).toEqual({ container: "unknown", codec: "unknown" });
    expect(audioFormatOf(new Uint8Array())).toEqual({ container: "unknown", codec: "unknown" });
    expect(isAacInMp4({ container: "unknown", codec: "unknown" })).toBe(false);
  });

  it("survives a recording cut short", () => {
    const whole = recording("chrome-aac.mp4");
    for (const length of [8, 40, 200, 600]) {
      expect(audioFormatOf(whole.subarray(0, length)).container).toBe("mp4");
    }
  });
});

describe("describeAudioFormat", () => {
  it("says it on one line", () => {
    expect(describeAudioFormat({ container: "mp4", codec: "aac-lc", sampleRate: 44_100, channels: 1 })).toBe("mp4 aac-lc 44100 Hz 1 ch");
    expect(describeAudioFormat({ container: "unknown", codec: "unknown" })).toBe("unknown unknown");
  });
});

describe("preferredTypes", () => {
  it("asks for AAC by name before plain MP4, which Chrome fills with Opus", () => {
    expect(preferredTypes[0]).toBe("audio/mp4;codecs=mp4a.40.2");
    expect(preferredTypes.indexOf("audio/mp4")).toBeGreaterThan(0);
  });
});
