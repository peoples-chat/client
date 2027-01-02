// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/onboarding/remotesigner/
// RemoteSignerFailure.kt
// Why a pairing stopped, in the user's words. The core says why (`PairingFailure`).
import type { PairingFailure, PairingLinkError } from "../../../backend/backend";
import type { MessageKey } from "../../../i18n";

export const failureMessage: Record<PairingFailure, MessageKey> = {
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

export const linkErrorMessage: Record<PairingLinkError, MessageKey> = {
  notBunkerLink: "remoteSigner.error-not-bunker-link",
  invalid: "remoteSigner.error-invalid-link",
};
