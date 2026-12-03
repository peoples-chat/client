// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Views/GroupDetails/GroupDetailsLeaveSection.swift,
// GroupDisbandStatusSection.swift and Views/ChatDestructiveActionsConfirmation.swift
// The foot of a group's details: where ending it stands, a leave that cannot finish, leaving or removing the chat, and
// ending the group.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { GroupConversationSnapshot } from "../../../backend/backend";
import { useBackend } from "../../../backend/context";
import { useT } from "../../../i18n";
import { Button, ConfirmDialog, InfoCard, ListRow, SectionHeading, Spinner } from "../../../ui";
import type { AdvisoryPrompter } from "./advisory";
import { AdminHandoffSheet } from "./AdminHandoffSheet";
import { BlockedLeaveNotice, useCancelLeave } from "./BlockedLeaveNotice";
import {
  blockerMessage,
  canEndGroup,
  disbandFailureMessage,
  disbandState,
  disbandStatus,
  type GroupDisbandStatus,
  showsEndGroup,
} from "./disband";
import { GroupEnding } from "./endGroup";
import { destructiveActionFor, isLeaveBlocked, lastAdminResolution, leaveGuidance, offersCancelLeave } from "./leave";
import { leaveLabel, leaveMessage, leaveTitle, localDeleteMessage, localDeleteTitle } from "./presentation";
import { subjectOf, useLeaveFlow } from "./useLeaveFlow";
import "./lifecycle.css";

export function LeaveSection({
  scopeId,
  snapshot,
  busy,
  prompter,
  refresh,
  showSteppedDown,
}: {
  scopeId: string;
  snapshot: GroupConversationSnapshot;
  /** The details screen is making another change. */
  busy: boolean;
  prompter: AdvisoryPrompter;
  refresh: () => Promise<void>;
  /** Shows the account no longer an admin while its step down before leaving is published. */
  showSteppedDown?: () => void;
}) {
  const t = useT();
  const backend = useBackend();
  const { group } = snapshot.details;
  const { groupIdHex, selfMembership: membership } = group;
  const state = snapshot.managementState;

  // A new one for each time the section is shown: who asked is gone once it is not.
  const shown = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    shown.current = controller;
    return () => controller.abort();
  }, []);
  const ending = useMemo(
    () =>
      new GroupEnding(backend, scopeId, groupIdHex, {
        groupDidChange: refresh,
        get signal() {
          return shown.current.signal;
        },
      }),
    [backend, scopeId, groupIdHex, refresh],
  );
  const progress = useSyncExternalStore(ending.subscribe, ending.current);
  const reported = useMemo(() => disbandState(state, group), [state, group]);
  useEffect(() => ending.snapshotDidChange(reported), [ending, reported]);
  const disband = ending.reconciled(reported);
  const { lifecycle } = disband;

  const flow = useLeaveFlow(scopeId, groupIdHex, { prompter, refresh, showSteppedDown });
  const cancelLeave = useCancelLeave(scopeId, groupIdHex, refresh);
  const [confirmingEnd, setConfirmingEnd] = useState(false);

  const resolution = lastAdminResolution(state.memberActions);
  const action = destructiveActionFor(membership, state, lifecycle, resolution);
  const guidance = leaveGuidance(membership, state, lifecycle, resolution);
  const subject = subjectOf(snapshot);
  const inFlight = busy || flow.progress !== null || ending.isBusy;
  const footer = [
    blockerMessage(disband),
    lifecycle === "ended" ? t("groupLifecycle.delete-message-ended") : guidance,
  ].filter((text): text is string => text !== null);

  return (
    <section aria-label={t("groupLifecycle.group-status")} data-testid="group-lifecycle">
      <DisbandStatus
        status={disbandStatus(disband)}
        dismissing={progress.isDismissingFailure}
        onDismiss={() => void ending.dismissFailure()}
      />
      {isLeaveBlocked(state) && (
        <div className="lifecycle-cards">
          <BlockedLeaveNotice
            canCancel={offersCancelLeave(state)}
            cancelling={cancelLeave.cancelling}
            failure={cancelLeave.failure}
            onCancel={() => void cancelLeave.cancel()}
          />
        </div>
      )}
      {action === "leave" && (
        <ListRow
          icon="arrow-up-right"
          danger
          label={flow.progress === "leaving" || flow.progress === "handingOff" ? t("groupLifecycle.leaving") : leaveLabel(subject)}
          disabled={inFlight}
          trailing={flow.progress === "leaving" || flow.progress === "handingOff" ? <Spinner /> : undefined}
          onClick={() => void flow.prepareLeave()}
          data-testid="group-leave"
        />
      )}
      {action === "deleteLocally" && (
        <ListRow
          icon="trash"
          danger
          label={flow.progress === "removing" ? t("groupLifecycle.removing") : t("groupLifecycle.remove-local")}
          subtitle={t("groupLifecycle.remove-local-help")}
          disabled={inFlight}
          trailing={flow.progress === "removing" ? <Spinner /> : undefined}
          onClick={() => flow.requestDelete(lifecycle)}
          data-testid="group-remove-local"
        />
      )}
      {showsEndGroup(disband) && (
        <ListRow
          icon="close"
          danger
          label={progress.isEnding ? t("groupLifecycle.ending-group") : t("groupLifecycle.end-group")}
          disabled={!canEndGroup(disband) || inFlight}
          trailing={progress.isEnding ? <Spinner /> : undefined}
          onClick={() => setConfirmingEnd(true)}
          data-testid="group-end"
        />
      )}
      {footer.map((text) => (
        <p key={text} className="lifecycle-note" data-testid="group-lifecycle-note">
          {text}
        </p>
      ))}

      {flow.step?.type === "confirmLeave" && (
        <ConfirmDialog
          title={leaveTitle(flow.step.subject)}
          message={leaveMessage(flow.step.subject, flow.step.requiresSelfDemote)}
          action={{ label: t("groupLifecycle.leave-chat"), destructive: true }}
          onConfirm={() => void flow.confirmLeave()}
          onClose={flow.dismiss}
          data-testid="leave-confirm"
        />
      )}
      {flow.step?.type === "confirmDelete" && (
        <ConfirmDialog
          title={localDeleteTitle(flow.step.subject)}
          message={localDeleteMessage(flow.step.lifecycle)}
          action={{ label: t("groupLifecycle.remove-local"), destructive: true }}
          onConfirm={() => void flow.confirmDelete()}
          onClose={flow.dismiss}
          data-testid="delete-confirm"
        />
      )}
      {flow.step?.type === "handoff" && (
        <AdminHandoffSheet
          subject={flow.step.subject}
          candidates={flow.step.candidates}
          disabled={inFlight}
          onConfirm={(successor) => void flow.confirmHandoff(successor)}
          onClose={flow.dismiss}
        />
      )}
      {flow.step?.type === "alert" && (
        <ConfirmDialog
          title={flow.step.alert.title}
          message={flow.step.alert.message}
          cancelLabel={t("groupLifecycle.ok")}
          onClose={flow.dismiss}
          data-testid="leave-alert"
        />
      )}
      {confirmingEnd && (
        <ConfirmDialog
          title={t("groupLifecycle.end-title")}
          message={t("groupLifecycle.end-message")}
          action={{ label: t("groupLifecycle.end-group"), destructive: true }}
          onConfirm={() => void ending.endGroup(disband, prompter)}
          onClose={() => setConfirmingEnd(false)}
          data-testid="end-confirm"
        />
      )}
      {progress.alert && (
        <ConfirmDialog
          title={progress.alert.title}
          message={progress.alert.message}
          cancelLabel={t("groupLifecycle.ok")}
          onClose={() => ending.clearAlert()}
          data-testid="end-alert"
        />
      )}
    </section>
  );
}

function DisbandStatus({
  status,
  dismissing,
  onDismiss,
}: {
  status: GroupDisbandStatus;
  dismissing: boolean;
  onDismiss: () => void;
}) {
  const t = useT();
  if (status.type === "none") return null;
  return (
    <>
      <SectionHeading>{t("groupLifecycle.group-status")}</SectionHeading>
      <div className="lifecycle-cards" data-testid={`disband-${status.type}`}>
        {status.type === "pending" && (
          <InfoCard icon="clock" tone="warning" title={t("groupLifecycle.ending-group")}>
            <p className="lifecycle-card-body">{t("groupLifecycle.ending-detail")}</p>
          </InfoCard>
        )}
        {status.type === "failed" && (
          <InfoCard icon="info" tone="warning" title={disbandFailureMessage(status.reason)}>
            <div className="lifecycle-card-actions">
              <Button
                emphasis="secondary"
                size="compact"
                disabled={dismissing}
                loading={dismissing}
                data-testid="disband-dismiss"
                onClick={onDismiss}
              >
                {t("groupLifecycle.dismiss")}
              </Button>
            </div>
          </InfoCard>
        )}
        {status.type === "disbanded" && (
          <InfoCard icon="close" title={t("groupLifecycle.ended")}>
            <p className="lifecycle-card-body">{t("groupLifecycle.ended-detail")}</p>
          </InfoCard>
        )}
      </div>
    </>
  );
}
