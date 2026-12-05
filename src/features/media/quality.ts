// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/MediaQuality.swift (MediaQuality.audioBitrateBps,
// MediaQualityStore) and Conversation/VoiceRecordingMicrophone.swift (the recorder's bitrate)
// How much the photos and voice notes the user sends are compressed: Standard or High. Kept on the device, not with an account:
// it is a matter of the device and its connection. The back end does the compressing (src-tauri/src/media/write/quality.rs).
import type { MediaQuality } from "../../backend/backend";
import { deviceStorage } from "../../app/session";

export const qualityKey = "media.sendQuality";

export const qualities: readonly MediaQuality[] = ["standard", "high"];

export const defaultQuality: MediaQuality = "standard";

type Storage = Pick<ReturnType<typeof deviceStorage>, "getItem">;

/** The saved choice. White Noise's older names stay readable: `original` is High, `low` Standard. */
export function sendQuality(storage: Storage = deviceStorage()): MediaQuality {
  const raw = storage.getItem(qualityKey);
  if (raw === "high" || raw === "original") return "high";
  return defaultQuality;
}

export function setSendQuality(quality: MediaQuality, storage: Pick<ReturnType<typeof deviceStorage>, "setItem"> = deviceStorage()) {
  storage.setItem(qualityKey, quality);
}

/** What a voice note is recorded at: 64 kbit/s at Standard, 96 at High. */
export const voiceBitrate = (quality: MediaQuality): number => (quality === "high" ? 96_000 : 64_000);
