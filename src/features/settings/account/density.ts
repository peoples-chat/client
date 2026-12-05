// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppDensity.swift
// How closely chats and messages are spaced. Text keeps its size. The chat list and the timeline read `useDensity().metrics`.
import { useSyncExternalStore } from "react";
import { deviceStorage } from "../../../app/session";

export const densities = ["compact", "standard", "comfortable"] as const;
export type Density = (typeof densities)[number];
export const densityKey = "appearance.density";

export interface DensityMetrics {
  chatRowInset: number;
  chatRowAvatar: number;
  chatRowAvatarGap: number;
  chatRowLineGap: number;
  chatRowPreviewLines: number;
  timelineRowGap: number;
  timelineClusterGap: number;
  timelineHeadingGap: number;
  bubbleMetadataGap: number;
}

export const densityMetrics: Record<Density, DensityMetrics> = {
  compact: {
    chatRowInset: 2, chatRowAvatar: 44, chatRowAvatarGap: 10, chatRowLineGap: 1, chatRowPreviewLines: 1,
    timelineRowGap: 1, timelineClusterGap: 9, timelineHeadingGap: 4, bubbleMetadataGap: 1,
  },
  standard: {
    chatRowInset: 6, chatRowAvatar: 56, chatRowAvatarGap: 12, chatRowLineGap: 2, chatRowPreviewLines: 2,
    timelineRowGap: 3, timelineClusterGap: 16, timelineHeadingGap: 8, bubbleMetadataGap: 3,
  },
  comfortable: {
    chatRowInset: 11, chatRowAvatar: 64, chatRowAvatarGap: 14, chatRowLineGap: 4, chatRowPreviewLines: 2,
    timelineRowGap: 8, timelineClusterGap: 22, timelineHeadingGap: 14, bubbleMetadataGap: 5,
  },
};

/** Anything unknown is the standard. */
export const resolveDensity = (stored: string | null): Density => densities.find((name) => name === stored) ?? "standard";

let density = resolveDensity(deviceStorage().getItem(densityKey));
const listeners = new Set<() => void>();

export function setDensity(next: Density) {
  density = next;
  deviceStorage().setItem(densityKey, next);
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDensity() {
  const current = useSyncExternalStore(subscribe, () => density);
  return { density: current, metrics: densityMetrics[current], setDensity };
}
