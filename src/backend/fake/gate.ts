// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/DebugSupport/FfiGates.swift.

/** Holds calls, so a test can look at a screen that waits. */
export interface Gate {
  /** Resolves when the first call waits here. */
  reached: Promise<void>;
  /** Lets the waiting calls go on, and all later ones pass. */
  release(): void;
  pass(): Promise<void>;
}

export function openGate(): Gate {
  let reach = () => {};
  let release = () => {};
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    reached,
    release: () => release(),
    pass() {
      reach();
      return released;
    },
  };
}
