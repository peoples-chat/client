// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/UserFacingError.swift and
// whitenoise-ios/whitenoise-ios/Core/RuntimeLifecycle.swift
import type { RuntimeError, RuntimeErrorCode } from "../backend/backend";
import type { MessageKey } from "../i18n";

const MESSAGES: Record<RuntimeErrorCode, MessageKey> = {
  accountSessionBusy: "runtime-error.other",
  accountWorkerBusy: "runtime-error.account-busy",
  io: "runtime-error.other",
  keystoreUnavailable: "runtime-error.keystore",
  runtime: "runtime-error.other",
  runtimeBusy: "runtime-error.other",
  runtimeOwnershipContention: "runtime-error.busy",
  runtimeStopping: "runtime-error.other",
  runtimeUnavailable: "runtime-error.unavailable",
  storageBusy: "runtime-error.other",
  storageClosed: "runtime-error.other",
  storageFull: "runtime-error.storage-full",
  storageRootUnavailable: "runtime-error.storage-root",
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
  return error ? MESSAGES[error.code] : "runtime-error.other";
}
