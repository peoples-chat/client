// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Components/WNZoomScrollView.swift and
// Conversation/MessageBubble.swift (MediaFullscreenDismiss)
// Where a picture is when it is made larger, without a screen. Points are from the middle of the viewer.
import type { Size } from "./rules";

export interface Zoom {
  scale: number;
  x: number;
  y: number;
}

export interface Point {
  x: number;
  y: number;
}

export const fitted: Zoom = { scale: 1, x: 0, y: 0 };
export const maxScale = 5;
export const doubleTapScale = 2;

export const isZoomed = ({ scale }: Zoom) => scale > 1.01;

/** The picture as large as fits. */
export function fit(natural: Size, viewport: Size): Size {
  const scale = Math.min(viewport.width / natural.width, viewport.height / natural.height);
  return Number.isFinite(scale) && scale > 0 ? { width: natural.width * scale, height: natural.height * scale } : viewport;
}

/** No empty room inside the picture's edges while it is larger than the viewer. */
export function clamped({ scale, x, y }: Zoom, picture: Size, viewport: Size): Zoom {
  if (scale <= 1) return fitted;
  const room = (length: number, available: number) => Math.max(0, (length * scale - available) / 2);
  const within = (value: number, most: number) => Math.min(most, Math.max(-most, value)) || 0;
  return { scale, x: within(x, room(picture.width, viewport.width)), y: within(y, room(picture.height, viewport.height)) };
}

/** What is at `at` stays there. */
export function zoomedTo(zoom: Zoom, scale: number, at: Point, picture: Size, viewport: Size): Zoom {
  const next = Math.min(maxScale, Math.max(1, scale));
  const ratio = next / zoom.scale;
  return clamped({ scale: next, x: at.x - (at.x - zoom.x) * ratio, y: at.y - (at.y - zoom.y) * ratio }, picture, viewport);
}

const dismissDistance = 120;
const pageDistance = 60;
const verticalDominance = 1.2;

/** What a drag of a picture that fits does when it is let go. */
export function dragOutcome({ x, y }: Point): "dismiss" | "previous" | "next" | null {
  if (y > Math.abs(x) * verticalDominance) return y >= dismissDistance ? "dismiss" : null;
  if (Math.abs(x) < pageDistance || Math.abs(x) < Math.abs(y)) return null;
  return x > 0 ? "previous" : "next";
}
