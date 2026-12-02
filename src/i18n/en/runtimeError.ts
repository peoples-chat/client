// SPDX-License-Identifier: AGPL-3.0-only
// Why the runtime could not start.
export const runtimeError = {
  "account-busy": "This account is still catching up. Try again in a moment.",
  busy: "peoples.chat is still finishing another secure background operation. Please try again.",
  keystore: "The account keystore is unavailable right now.",
  "key-missing": "This account’s private key isn’t stored on this device.",
  other: "Please try again.",
  "storage-full": "This device is out of storage. Free up some space and try again.",
  "storage-root": "The storage folder could not be created.",
  unavailable: "The secure runtime isn't ready yet. Try again in a moment.",
} as const;
