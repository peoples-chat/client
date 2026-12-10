// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Conversation/GroupRecoveryView.swift (GroupRecoveryView,
// GroupSyncParkedBanner, GroupCommitRefusalBanner, the rejoin sheet), with the blocked leave of
// whitenoise-mac/whitenoise-mac/Views/BlockedLeaveViews.swift and the end of the group of Core/GroupDisband.swift
// and whitenoise-ios/whitenoise-ios/Core/HistoryNotices.swift (the notice of a group)
// Above an open conversation: what is wrong with being in step with its group, and what the user can do about it. In the
// composer's place: that nothing can be written any more.
import { type ReactNode, useCallback, useState } from "react";
import type { GroupConversationSnapshot, GroupRejoinInvitation, PresentedChatRow } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { useLoad } from "../../../backend/hooks";
import { useT } from "../../../i18n";
import { Button, Icon, InfoCard, Sheet } from "../../../ui";
import type { ChatScope } from "../../chats/useChats";
import { noteLocalPrune } from "../../conversation/timeline/prunes";
import { ChatHistoryReceivingNotice } from "../../devices/ImportedHistory";
import { HistoryNoticeBanner, useHistoryNotices } from "../../safety/HistoryNotices";
import { groupNoticeCause, historyMessage } from "../../safety/rules";
import { BlockedLeaveNotice, useCancelLeave } from "./BlockedLeaveNotice";
import { composerNotice, disbandState } from "./disband";
import { isLeaveBlocked, offersCancelLeave } from "./leave";
import { recoveryNeedsAttention, refusalMessage } from "./presentation";
import { type GroupRecovery, useGroupRecovery } from "./useGroupRecovery";
import "./lifecycle.css";

export interface GroupStatus {
  /** Above the messages, as White Noise's GroupRecoveryView. Nothing for an invitation that was not answered. */
  banners: ReactNode;
  /**
   * In the composer's place (ConversationViewModel.inactiveGroupMessage, cancelBlockedLeave): that the group is ending or
   * has ended, or a leave that cannot finish with its Cancel. Null where the composer stands.
   */
  inPlaceOfComposer: ReactNode;
  /** The group as it was read last. */
  group: GroupConversationSnapshot["details"]["group"] | null;
  /** Its members as it was read last, for the colours of their names (U26). None until it is read. */
  members: GroupConversationSnapshot["details"]["members"];
}

const noMembers: GroupConversationSnapshot["details"]["members"] = [];

/**
 * What is wrong with being in step with the group of an open conversation, for its screen to place. `epoch` is the
 * conversation's: when it moves, the group is read again.
 */
export function useGroupStatus(scope: ChatScope, chat: PresentedChatRow, epoch: string | null = null): GroupStatus {
  const t = useT();
  const { groupIdHex } = chat.row;
  // An invitation that was not answered shows the invitation, and its group is not read for this.
  const answered = !chat.row.pendingConfirmation;
  const recovery = useGroupRecovery(scope.scopeId, scope.accountIdHex, groupIdHex, answered, epoch);
  const cancelLeave = useCancelLeave(scope.scopeId, groupIdHex, recovery.refresh);
  const history = useHistoryNotices(scope.scopeId);
  const [reviewing, setReviewing] = useState<GroupRejoinInvitation | null>(null);
  const { status, snapshot } = recovery;
  if (!answered) return { banners: null, inPlaceOfComposer: null, group: null, members: noMembers };
  const state = snapshot?.managementState;
  const notice = snapshot ? composerNotice(disbandState(snapshot.managementState, snapshot.details.group).lifecycle) : null;
  const noticeIds = status?.historyMayBeIncomplete ? status.historyNoticeIds : [];

  let inPlaceOfComposer: ReactNode = null;
  if (notice) {
    inPlaceOfComposer = (
      <footer className="lifecycle-composer" data-testid="composer">
        <p className="lifecycle-composer-notice" role="status" data-testid="group-ending-notice">
          <Icon name="info" size={18} />
          <span>{notice}</span>
        </p>
      </footer>
    );
  } else if (state && isLeaveBlocked(state)) {
    inPlaceOfComposer = (
      <footer className="lifecycle-composer" data-testid="composer">
        <BlockedLeaveNotice
          canCancel={offersCancelLeave(state)}
          cancelling={cancelLeave.cancelling}
          failure={cancelLeave.failure}
          onCancel={() => void cancelLeave.cancel()}
          data-testid="chat-blocked-leave"
        />
      </footer>
    );
  }

  const banners = (
    <div className="lifecycle-cards" data-testid="group-status">
      <ChatHistoryReceivingNotice groupIdHex={groupIdHex} />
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
      {noticeIds.length > 0 && (
        <div data-testid="group-history-notice">
          <HistoryNoticeBanner
            message={historyMessage(groupNoticeCause(noticeIds, history.notices), t)}
            dismissing={noticeIds.some((id) => history.dismissing.has(id))}
            onDismiss={() => {
              void (async () => {
                for (const id of noticeIds) await history.dismiss(id);
                await recovery.refresh();
              })();
            }}
          />
        </div>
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
        <RejoinSheet
          offer={reviewing}
          recovery={recovery}
          onClose={() => setReviewing(null)}
          // The group's state was replaced: the window is opened again over it (onRejoined).
          onRejoined={() => noteLocalPrune(scope.scopeId, groupIdHex)}
        />
      )}
    </div>
  );
  return { banners, inPlaceOfComposer, group: snapshot?.details.group ?? null, members: snapshot?.details.members ?? noMembers };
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
  onRejoined,
}: {
  offer: GroupRejoinInvitation;
  recovery: GroupRecovery;
  onClose: () => void;
  onRejoined: () => void;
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
    const succeeded = await recovery.decide(offer, confirm);
    onClose();
    if (succeeded && confirm) onRejoined();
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
