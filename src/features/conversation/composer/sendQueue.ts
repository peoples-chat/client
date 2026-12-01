// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/OutgoingSendQueue.swift

export type SendQueue = ReturnType<typeof createSendQueue>;

/** Runs what is put in one after the other, so that messages are admitted in the order they were sent in. */
export function createSendQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    /** Takes the next place at once. One that fails lets the next one run as if it had not. */
    enqueue<Value>(operation: () => Promise<Value>): Promise<Value> {
      const result = tail.then(operation);
      tail = result.catch(() => undefined);
      return result;
    },
  };
}
