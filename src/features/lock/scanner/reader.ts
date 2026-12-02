// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Profile/QRScannerView.swift (Coordinator, as Connect uses it)
// and QRScannerFrameDetector.swift (how often a frame is read)
// What a scanner makes of the codes in the camera's frames: one answer for a good code, one hint for wrong ones.

/** A frame is read this often, in milliseconds. */
export const frameInterval = 200;
/** A code has to be away this long before it counts as a new one. */
const rearmDelay = 1000;

export interface ReaderOptions {
  validate(payload: string): boolean;
  onScan(payload: string): void;
  onInvalid(): void;
  onInvalidCleared(): void;
}

/** Times are milliseconds of a clock that never goes back. */
export function createReader({ validate, onScan, onInvalid, onInvalidCleared }: ReaderOptions) {
  let enabled = true;
  let scanned = false;
  let lastRejected: string | null = null;
  let reportedInvalid = false;
  let invalidAbsentSince: number | null = null;
  let earliestFrame: number | null = null;
  let previous: string | null = null;
  let previousRearmAt: number | null = null;

  return {
    /** The codes in a frame. A frame that could not be read is none: it does not say that a code is gone. */
    receiveFrame(payloads: string[], now: number) {
      if (!enabled || scanned || (earliestFrame !== null && now < earliestFrame)) return;
      if (invalidAbsentSince !== null && now - invalidAbsentSince >= rearmDelay) {
        invalidAbsentSince = null;
        lastRejected = null;
        reportedInvalid = false;
        onInvalidCleared();
      }
      if (previousRearmAt !== null && now >= previousRearmAt) {
        previous = null;
        previousRearmAt = null;
      }
      let rejected: string | null = null;
      for (const payload of payloads) {
        if (payload === previous) continue;
        if (payload !== lastRejected && validate(payload)) {
          scanned = true;
          invalidAbsentSince = null;
          previous = payload;
          previousRearmAt = null;
          onScan(payload);
          return;
        }
        rejected = payload;
      }
      if (rejected === null) {
        if (reportedInvalid) invalidAbsentSince ??= now;
        return;
      }
      invalidAbsentSince = null;
      lastRejected = rejected;
      if (!reportedInvalid) {
        reportedInvalid = true;
        onInvalid();
      }
    },

    /** Off while what was scanned is shown. The same code has to wait a moment after that. */
    setEnabled(next: boolean, now: number) {
      if (enabled === next) return;
      enabled = next;
      invalidAbsentSince = null;
      earliestFrame = now;
      previousRearmAt = next && previous !== null ? now + rearmDelay : null;
      if (!next) return;
      scanned = false;
      lastRejected = null;
      reportedInvalid = false;
    },
  };
}

export type Reader = ReturnType<typeof createReader>;
