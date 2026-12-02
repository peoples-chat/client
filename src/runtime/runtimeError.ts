// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/UserFacingError.swift and
// whitenoise-ios/whitenoise-ios/Core/RuntimeLifecycle.swift, and whitenoise-mac/whitenoise-mac/Core/UserFacingError.swift
// (SecretNotFound)
import type { RuntimeError, RuntimeErrorCode } from "../backend/backend";
import type { MessageKey } from "../i18n";

const MESSAGES: Record<RuntimeErrorCode, MessageKey> = {
  accountSessionBusy: "runtimeError.other",
  accountWorkerBusy: "runtimeError.account-busy",
  io: "runtimeError.other",
  keystoreUnavailable: "runtimeError.keystore",
  runtime: "runtimeError.other",
  runtimeBusy: "runtimeError.other",
  runtimeOwnershipContention: "runtimeError.busy",
  runtimeStopping: "runtimeError.other",
  runtimeUnavailable: "runtimeError.unavailable",
  secretNotFound: "runtimeError.key-missing",
  storageBusy: "runtimeError.other",
  storageClosed: "runtimeError.other",
  storageFull: "runtimeError.storage-full",
  storageRootUnavailable: "runtimeError.storage-root",
};

/** `failure` if it is an error of a runtime command. `null` for anything else. */
export function asRuntimeError(failure: unknown): RuntimeError | null {
  if (typeof failure !== "object" || failure === null || !("code" in failure)) return null;
  const { code } = failure;
  return typeof code === "string" && Object.hasOwn(MESSAGES, code) ? { code: code as RuntimeErrorCode } : null;
}

/** The text that explains `failure` to the user. */
export function runtimeErrorMessage(failure: unknown): MessageKey {
  const error = asRuntimeError(failure);
  return error ? MESSAGES[error.code] : "runtimeError.other";
}
