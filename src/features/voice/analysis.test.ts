// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Models/MessengerModels.swift (MessageAudioMetadataCache).
// A waveform that could not be read is read again the next time, not remembered as nothing. #955.
import { afterEach, describe, expect, it, vi } from "vitest";
import { metadataOf } from "./analysis";

afterEach(() => vi.unstubAllGlobals());

class FakeContext {
  async decodeAudioData() {
    return { numberOfChannels: 1, duration: 2, getChannelData: () => new Float32Array(4800) };
  }
  async close() {}
}

describe("the waveform of a sound", () => {
  it("is read again after a failure", async () => {
    vi.stubGlobal("AudioContext", FakeContext);
    const fetch = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue({ arrayBuffer: async () => new ArrayBuffer(8) });
    vi.stubGlobal("fetch", fetch);

    expect(await metadataOf("failed-once", "blob:a")).toBeNull();
    const again = await metadataOf("failed-once", "blob:a");
    expect(again?.durationSeconds).toBe(2);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("is kept once it was read", async () => {
    vi.stubGlobal("AudioContext", FakeContext);
    const fetch = vi.fn().mockResolvedValue({ arrayBuffer: async () => new ArrayBuffer(8) });
    vi.stubGlobal("fetch", fetch);

    await metadataOf("read", "blob:b");
    await metadataOf("read", "blob:b");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
