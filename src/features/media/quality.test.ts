// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: the cases of whitenoise-ios/whitenoise-iosTests (MediaQualityStore: the default). The
// legacy names are read by the core now (core/crates/domain/src/session/settings.rs).
import { beforeEach, describe, expect, test } from "vitest";
import { forgetDeviceSettings } from "../../backend/deviceSettings";
import { sendQuality, setSendQuality, voiceBitrate } from "./quality";

beforeEach(() => forgetDeviceSettings());

describe("the Sent Media Quality", () => {
  test("is Standard until High is chosen", () => {
    expect(sendQuality()).toBe("standard");
    setSendQuality("high");
    expect(sendQuality()).toBe("high");
    setSendQuality("standard");
    expect(sendQuality()).toBe("standard");
  });

  test("records voice notes at 64 kbit/s at Standard and 96 at High", () => {
    expect(voiceBitrate("standard")).toBe(64_000);
    expect(voiceBitrate("high")).toBe(96_000);
  });
});
