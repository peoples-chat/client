// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: the cases of whitenoise-ios/whitenoise-iosTests (MediaQualityStore: the default, the legacy names)
import { describe, expect, test } from "vitest";
import { qualityKey, sendQuality, setSendQuality, voiceBitrate } from "./quality";

const store = (saved: string | null) => {
  const items = new Map<string, string>(saved === null ? [] : [[qualityKey, saved]]);
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
};

describe("the Sent Media Quality", () => {
  test("is Standard until High is chosen, under White Noise's key", () => {
    const storage = store(null);
    expect(sendQuality(storage)).toBe("standard");
    setSendQuality("high", storage);
    expect(storage.getItem("media.sendQuality")).toBe("high");
    expect(sendQuality(storage)).toBe("high");
    setSendQuality("standard", storage);
    expect(sendQuality(storage)).toBe("standard");
  });

  test("reads the older names: original is High, low and anything else Standard", () => {
    expect(sendQuality(store("original"))).toBe("high");
    expect(sendQuality(store("low"))).toBe("standard");
    expect(sendQuality(store("bogus"))).toBe("standard");
  });

  test("records voice notes at 64 kbit/s at Standard and 96 at High", () => {
    expect(voiceBitrate("standard")).toBe(64_000);
    expect(voiceBitrate("high")).toBe(96_000);
  });
});
