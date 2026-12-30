// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/MediaQuality.swift (MediaQuality.audioBitrateBps,
// MediaQualityStore) and Conversation/VoiceRecordingMicrophone.swift (the recorder's bitrate)
// How much the photos and voice notes the user sends are compressed: Standard or High. Kept on the device, not with an account:
// it is a matter of the device and its connection. The core keeps it (src/backend/deviceSettings.ts) and does the
// compressing (core/crates/media/src/quality.rs).
import type { MediaQuality } from "../../backend/backend";
import { changeDeviceSettings, deviceSettings } from "../../backend/deviceSettings";

export const qualities: readonly MediaQuality[] = ["standard", "high"];

export const defaultQuality: MediaQuality = "standard";

/** The saved choice. */
export const sendQuality = (): MediaQuality => deviceSettings().sendQuality;

export const setSendQuality = (quality: MediaQuality) => void changeDeviceSettings({ sendQuality: quality });

/** What a voice note is recorded at: 64 kbit/s at Standard, 96 at High. */
export const voiceBitrate = (quality: MediaQuality): number => (quality === "high" ? 96_000 : 64_000);
