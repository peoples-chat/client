// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/settings/
// RemoteSignerAccountSection.kt (remoteSignerStatusRes, remoteSignerStatusText). What a state allows is the core's
// (`actions`, core/crates/domain/src/identity/nip46/mod.rs).
import type { RemoteSignerAccountStatus, RemoteSignerHealth, SignerAction } from "../../../backend/backend";
import type { MessageKey, Translate } from "../../../i18n";

export const signerActionLabel: Record<SignerAction, MessageKey> = {
  retry: "remoteSigner.action-retry",
  openApproval: "remoteSigner.approval-open",
  finishApproval: "remoteSigner.approval-done",
  review: "remoteSigner.action-review",
  pairAgain: "remoteSigner.action-pair-again",
  disconnect: "remoteSigner.action-disconnect",
};

const statusText: Record<RemoteSignerHealth, MessageKey> = {
  paired: "remoteSigner.status-paired",
  connecting: "remoteSigner.status-connecting",
  reconnecting: "remoteSigner.status-reconnecting",
  approvalNeeded: "remoteSigner.status-approval",
  permissionReview: "remoteSigner.status-permissions",
  unreachable: "remoteSigner.status-unreachable",
  declined: "remoteSigner.status-declined",
  disconnected: "remoteSigner.status-disconnected",
  pairingEnded: "remoteSigner.status-ended",
};

/** The status line; a browser check names the page's host before anything can be opened. */
export function signerStatusText(t: Translate, status: RemoteSignerAccountStatus): string {
  if (status.health !== "approvalNeeded") return t(statusText[status.health]);
  const host = status.approval?.host;
  return host
    ? t("remoteSigner.status-approval-host", { host })
    : t("remoteSigner.status-approval-unsupported");
}
