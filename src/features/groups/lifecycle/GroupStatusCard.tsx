// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Conversation/GroupRecoveryView.swift (GroupRecoveryView,
// GroupSyncParkedBanner, GroupCommitRefusalBanner, the rejoin sheet), with the blocked leave of
// whitenoise-mac/whitenoise-mac/Views/BlockedLeaveViews.swift and the end of the group of Core/GroupDisband.swift
// Above an open conversation: what is wrong with being in step with its group, and what the user can do about it.
import { useCallback, useState } from "react";
import type { GroupRejoinInvitation, PresentedChatRow } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { useLoad } from "../../../backend/hooks";
import { useT } from "../../../i18n";
import { Button, InfoCard, Sheet } from "../../../ui";
import type { ChatScope } from "../../chats/useChats";
import { BlockedLeaveNotice, useCancelLeave } from "./BlockedLeaveNotice";
import { composerNotice, disbandState } from "./disband";
import { isLeaveBlocked, offersCancelLeave } from "./leave";
import { recoveryNeedsAttention, refusalMessage } from "./presentation";
import { type GroupRecovery, useGroupRecovery } from "./useGroupRecovery";
import "./lifecycle.css";

/** Nothing for an invitation that was not answered: the invitation is shown in its place. */
export function GroupStatusCard({ scope, chat }: { scope: ChatScope; chat: PresentedChatRow | undefined }) {
  if (!chat || chat.row.pendingConfirmation) return null;
  return <StatusOf key={chat.row.groupIdHex} scope={scope} groupIdHex={chat.row.groupIdHex} />;
}

function StatusOf({ scope, groupIdHex }: { scope: ChatScope; groupIdHex: string }) {
  const t = useT();
  const recovery = useGroupRecovery(scope.scopeId, scope.accountIdHex, groupIdHex);
  const cancelLeave = useCancelLeave(scope.scopeId, groupIdHex, recovery.refresh);
  const [reviewing, setReviewing] = useState<GroupRejoinInvitation | null>(null);
  const { status, snapshot } = recovery;
  const state = snapshot?.managementState;
  const notice = snapshot ? composerNotice(disbandState(snapshot.managementState, snapshot.details.group).lifecycle) : null;

  return (
    <div className="lifecycle-cards" data-testid="group-status">
      {notice && (
        <div role="status" data-testid="group-ending-notice">
          <InfoCard icon="info">{notice}</InfoCard>
        </div>
      )}
      {state && isLeaveBlocked(state) && (
        <BlockedLeaveNotice
          canCancel={offersCancelLeave(state)}
          cancelling={cancelLeave.cancelling}
          failure={cancelLeave.failure}
          onCancel={() => void cancelLeave.cancel()}
          data-testid="chat-blocked-leave"
        />
      )}
      {recovery.syncParked && (
        <Banner
          title={t("groupLifecycle.sync-parked-title")}
          message={recovery.syncRetryError ?? t("groupLifecycle.sync-parked-detail")}
          action={t("ui.retry")}
          busyLabel={t("groupLifecycle.retrying")}
          busy={recovery.retryingSync}
          onAction={() => void recovery.retrySync()}
          data-testid="sync-parked"
        />
      )}
      {recovery.refusedRelays.length > 0 && (
        <Banner
          title={t("groupLifecycle.refused-title")}
          message={recovery.refusalDismissError ?? refusalMessage(recovery.refusedRelays)}
          action={t("groupLifecycle.dismiss")}
          busyLabel={t("groupLifecycle.dismiss")}
          busy={recovery.dismissingRefusal}
          onAction={() => void recovery.dismissRefusal()}
          data-testid="commit-refused"
        />
      )}
      {status && recoveryNeedsAttention(status) && (
        <div data-testid="group-recovery">
          <InfoCard icon="shield" tone={status.automaticRecoveryFailed || status.failedReinvites > 0 ? "warning" : "info"}>
            {status.automaticRecoveryFailed && <p className="lifecycle-card-body">{t("groupLifecycle.recovery-failed")}</p>}
            {status.pendingReinvites > 0 && <p className="lifecycle-card-body">{t("groupLifecycle.reinvites-pending")}</p>}
            {status.failedReinvites > 0 && <p className="lifecycle-card-body">{t("groupLifecycle.reinvites-failed")}</p>}
            {status.rejoinInvitations.length > 0 && (
              <div className="lifecycle-card-actions">
                {status.rejoinInvitations.map((offer) => (
                  <Button
                    key={offer.welcomeIdHex}
                    emphasis="secondary"
                    size="compact"
                    icon="users"
                    data-testid={`review-rejoin-${offer.welcomeIdHex}`}
                    onClick={() => setReviewing(offer)}
                  >
                    {t("groupLifecycle.review-rejoin")}
                  </Button>
                ))}
              </div>
            )}
          </InfoCard>
        </div>
      )}
      {recovery.errorMessage && (
        <div data-testid="group-recovery-error">
          <InfoCard icon="info" tone="warning">
            <p className="lifecycle-card-body" role="alert">
              {recovery.errorMessage}
            </p>
            <div className="lifecycle-card-actions">
              <Button
                emphasis="secondary"
                size="compact"
                data-testid="group-recovery-retry"
                onClick={() => void recovery.refresh()}
              >
                {t("ui.retry")}
              </Button>
            </div>
          </InfoCard>
        </div>
      )}
      {reviewing && (
        <RejoinSheet offer={reviewing} recovery={recovery} onClose={() => setReviewing(null)} />
      )}
    </div>
  );
}

function Banner({
  title,
  message,
  action,
  busyLabel,
  busy,
  onAction,
  "data-testid": testId,
}: {
  title: string;
  message: string;
  action: string;
  busyLabel: string;
  busy: boolean;
  onAction: () => void;
  "data-testid": string;
}) {
  return (
    <div data-testid={testId}>
      <InfoCard icon="info" tone="warning" title={title}>
        <p className="lifecycle-card-body">{message}</p>
        <div className="lifecycle-card-actions">
          <Button
            emphasis="secondary"
            size="compact"
            disabled={busy}
            loading={busy}
            data-testid={`${testId}-action`}
            onClick={onAction}
          >
            {busy ? busyLabel : action}
          </Button>
        </div>
      </InfoCard>
    </div>
  );
}

/** Who invites is shown: a newer copy alone is no reason to trust it. */
function RejoinSheet({
  offer,
  recovery,
  onClose,
}: {
  offer: GroupRejoinInvitation;
  recovery: GroupRecovery;
  onClose: () => void;
}) {
  const t = useT();
  const { commands } = useBackend();
  const load = useCallback(
    () => unwrap(commands.personProfile(offer.welcomerAccountIdHex)),
    [commands, offer.welcomerAccountIdHex],
  );
  const { state } = useLoad(load);
  const profile = state.status === "ready" ? state.data : null;
  const name = profile ? (profile.displayName ?? profile.pseudonym) : offer.welcomerAccountIdHex;
  const identity = profile?.npub ?? offer.welcomerAccountIdHex;

  async function decide(confirm: boolean) {
    await recovery.decide(offer, confirm);
    onClose();
  }

  return (
    <Sheet title={t("groupLifecycle.rejoin-title")} onClose={onClose} dismissible={!recovery.busy} data-testid="rejoin-sheet">
      <div className="lifecycle-sheet">
        <div className="lifecycle-identity">
          <span className="lifecycle-identity-key">{t("groupLifecycle.rejoin-invited-by")}</span>
          <span className="lifecycle-identity-name" data-testid="rejoin-inviter">
            {name}
          </span>
          <span className="lifecycle-identity-key ui-mono" data-testid="rejoin-inviter-key">
            {identity}
          </span>
        </div>
        <p>{t("groupLifecycle.rejoin-replaces")}</p>
        <p>{t("groupLifecycle.rejoin-trust")}</p>
        <div className="lifecycle-sheet-actions">
          <Button emphasis="secondary" size="standard" disabled={recovery.busy} data-testid="rejoin-cancel" onClick={onClose}>
            {t("ui.cancel")}
          </Button>
          <Button
            emphasis="danger"
            size="standard"
            disabled={recovery.busy}
            data-testid="rejoin-decline"
            onClick={() => void decide(false)}
          >
            {t("groupLifecycle.rejoin-decline")}
          </Button>
          <Button size="standard" disabled={recovery.busy} data-testid="rejoin-confirm" onClick={() => void decide(true)}>
            {t("groupLifecycle.rejoin-confirm")}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
