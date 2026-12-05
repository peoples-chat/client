// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/onboarding/remotesigner/
// RemoteSignerFailure.kt
// Why a pairing stopped, in the user's words.
import { commandErrorOf } from "../../../backend/backend";
import type { MessageKey } from "../../../i18n";

export type RemoteSignerFailure =
  | "declined"
  | "timedOut"
  | "unreachable"
  | "notSaved"
  | "signInFailed"
  | "unlinked"
  | "wrongAccount"
  | "unsupported"
  | "ended"
  | "permissionsChanged";

export const failureMessage: Record<RemoteSignerFailure, MessageKey> = {
  declined: "remoteSigner.error-declined",
  timedOut: "remoteSigner.error-timeout",
  unreachable: "remoteSigner.error-unreachable",
  notSaved: "remoteSigner.error-storage",
  signInFailed: "remoteSigner.error-sign-in",
  unlinked: "errors.account-unlinked",
  wrongAccount: "remoteSigner.error-wrong-account",
  unsupported: "remoteSigner.error-unsupported",
  ended: "remoteSigner.error-ended",
  permissionsChanged: "remoteSigner.error-unreachable",
};

/** These cannot be tried again with the same pairing: the user starts over. */
export const startsOver = (failure: RemoteSignerFailure): boolean =>
  failure === "unlinked" || failure === "wrongAccount" || failure === "unsupported" || failure === "ended";

/** A pairing or sign-in failure; `null` when the user cancelled, and the flow steps back. */
export function failureFor(error: unknown): RemoteSignerFailure | null {
  const answered = commandErrorOf(error);
  switch (answered?.code) {
    case "Nip46":
      return nip46Failure(answered.reason);
    case "AccountUnlinked":
      return "unlinked";
    case "ExternalSignerRejected":
      return "declined";
    case "ExternalSignerMismatch":
      return "wrongAccount";
    default:
      return "signInFailed";
  }
}

function nip46Failure(reason: Extract<ReturnType<typeof commandErrorOf>, { code: "Nip46" }>["reason"]) {
  switch (reason) {
    case "cancelled":
      return null;
    case "rejected":
      return "declined";
    case "timeout":
      return "timedOut";
    case "storage":
      return "notSaved";
    case "mismatch":
      return "wrongAccount";
    case "unsupported":
    case "invalid":
    case "proxyConfig":
      return "unsupported";
    case "loggedOut":
      return "ended";
    case "permissionApprovalRequired":
      return "permissionsChanged";
    case "unavailable":
    case "relayPublish":
    case "busy":
    case "disconnected":
    case "requestNotFound":
      return "unreachable";
  }
}
