// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/settings/
// RemoteSignerAccountSection.kt (RemoteSignerAccountActions, remoteSignerStatusRes, remoteSignerStatusText)
import type { RemoteSignerAccountStatus, RemoteSignerHealth } from "../../../backend/backend";
import type { MessageKey, Translate } from "../../../i18n";

export type SignerAction = "retry" | "openApproval" | "finishApproval" | "review" | "pairAgain" | "disconnect";

export const signerActionLabel: Record<SignerAction, MessageKey> = {
  retry: "remoteSigner.action-retry",
  openApproval: "remoteSigner.approval-open",
  finishApproval: "remoteSigner.approval-done",
  review: "remoteSigner.action-review",
  pairAgain: "remoteSigner.action-pair-again",
  disconnect: "remoteSigner.action-disconnect",
};

/** Only the way back that fits the state; a signer that works offers Disconnect alone. */
export function signerActions(status: RemoteSignerAccountStatus, approvalOpened: boolean): SignerAction[] {
  const recovery = ((): SignerAction[] => {
    switch (status.health) {
      case "approvalNeeded":
        // A page that is never opened: retrying asks the signer again instead.
        if (!status.approval?.host) return ["retry"];
        return approvalOpened ? ["openApproval", "finishApproval"] : ["openApproval"];
      case "permissionReview":
        return ["review"];
      case "unreachable":
      case "declined":
      case "disconnected":
        return ["retry", "pairAgain"];
      case "pairingEnded":
        return ["pairAgain"];
      case "paired":
      case "connecting":
      case "reconnecting":
        return [];
    }
  })();
  return status.canDisconnect ? [...recovery, "disconnect"] : recovery;
}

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
