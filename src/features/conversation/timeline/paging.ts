// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/TimelinePaginationVisibility.swift
// When an end of the loaded messages asks for the next page.

export const retryLimit = 2;

/** One end: it asks once each time the reader comes near it. */
export function createPagingEdge() {
  let visible = false;
  let requested = false;
  let retries = 0;

  function take(enabled: boolean): boolean {
    if (!visible || !enabled || requested) return false;
    requested = true;
    return true;
  }

  return {
    visibilityChanged(to: boolean, enabled: boolean): boolean {
      visible = to;
      if (!to) {
        requested = false;
        retries = 0;
      }
      return take(enabled);
    },
    retryRequested(enabled: boolean): boolean {
      if (retries >= retryLimit) return false;
      retries += 1;
      requested = false;
      return take(enabled);
    },
    enablementChanged: take,
    disappeared() {
      visible = false;
      requested = false;
    },
  };
}

/** How many heights of the viewport before the end the next page is asked for. */
const reachInViewports = 3;

export function isWithinReach(distanceToEdge: number, viewportHeight: number): boolean {
  if (!Number.isFinite(distanceToEdge) || !Number.isFinite(viewportHeight) || viewportHeight <= 0) return false;
  return distanceToEdge < viewportHeight * reachInViewports;
}
