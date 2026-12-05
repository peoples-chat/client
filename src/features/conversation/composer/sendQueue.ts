// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/OutgoingSendQueue.swift

export type SendQueue = ReturnType<typeof createSendQueue>;

/** Runs what is put in one after the other, so that messages are admitted in the order they were sent in. */
export function createSendQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  /** Put in and not finished. */
  let waiting = 0;
  const finished = () => {
    waiting -= 1;
  };
  return {
    /** Takes the next place at once. One that fails lets the next one run as if it had not. */
    enqueue<Value>(operation: () => Promise<Value>): Promise<Value> {
      waiting += 1;
      const result = tail.then(operation);
      tail = result.then(finished, finished);
      return result;
    },
    /** Something is running or waits for its turn. */
    busy: () => waiting > 0,
  };
}
