// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Models/MessengerModels.swift (MediaWaveformAnalyzer.metadata,
// MessageAudioMetadataCache) and whitenoise-ios/whitenoise-ios/Conversation/MessageBubble.swift (audioAnalysisByteLimit)
// The length and waveform of a sound that came, decoded here: the message carries neither.
import { useEffect, useState } from "react";
import type { AttachmentSource } from "../../backend/attachments";
import { analyzedWaveform } from "./rules";

/** Sound larger than this is not decoded for its waveform. */
export const analysisByteLimit = 16 * 1024 * 1024;
/** How many sounds' results are kept. */
export const cacheLimit = 128;

export interface SoundMetadata {
  durationSeconds: number | null;
  samples: number[];
}

const cache = new Map<string, Promise<SoundMetadata | null>>();

function remember(key: string, value: Promise<SoundMetadata | null>) {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > cacheLimit) {
    const [oldest] = cache.keys();
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Decodes a sound and reads its waveform; null when it cannot be decoded here. */
export async function analyze(url: string): Promise<SoundMetadata | null> {
  const AudioContextType = globalThis.AudioContext ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioContextType) return null;
  const response = await fetch(url);
  const bytes = await response.arrayBuffer();
  const context = new AudioContextType();
  try {
    const buffer = await context.decodeAudioData(bytes);
    if (buffer.numberOfChannels === 0) return null;
    return { durationSeconds: buffer.duration, samples: analyzedWaveform(buffer.getChannelData(0)) };
  } finally {
    void context.close().catch(() => {});
  }
}

/** What a sound is, once it is here: the same answer for the same bytes. */
export function metadataOf(key: string, url: string): Promise<SoundMetadata | null> {
  const known = cache.get(key);
  if (known) {
    remember(key, known);
    return known;
  }
  // A failure is not kept: the next time the sound is here it is read again.
  const made = analyze(url).catch(() => {
    if (cache.get(key) === made) cache.delete(key);
    return null;
  });
  remember(key, made);
  return made;
}

/** The length and waveform of `source`, once decoded; null until then or when it cannot be. */
export function useSoundMetadata(key: string, source: AttachmentSource | null): SoundMetadata | null {
  const [found, setFound] = useState<{ key: string; metadata: SoundMetadata } | null>(null);
  useEffect(() => {
    if (!source || source.byteCount > analysisByteLimit) return;
    let current = true;
    void metadataOf(key, source.url).then((metadata) => {
      if (current && metadata) setFound({ key, metadata });
    });
    return () => {
      current = false;
    };
  }, [key, source]);
  return found?.key === key ? found.metadata : null;
}
