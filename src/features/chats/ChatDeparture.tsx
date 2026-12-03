// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatsListView.swift (perform .leave and .delete,
// prepareLeave, startConfirmedLeave, deleteLocal), with the hand-over of a last admin from
// whitenoise-mac/whitenoise-mac/Core/WorkspaceState+Groups.swift through useLeaveFlow; drawn as the design's
// confirmations (5.2.4 s-m-chat-delete, 5.3.22 s-m-group-leave, 5.3.23 s-m-group-new-admin)
// Leaving a group or deleting a chat from its row in the list: the question, a successor for a last admin, what failed.
import { useEffect, useMemo, useRef } from "react";
import { useApp } from "../../app/context";
import { useT } from "../../i18n";
import { ConfirmDialog, useLatest } from "../../ui";
import { AdvisoryPrompt } from "../groups/details/AdvisoryPrompt";
import { AdminHandoffSheet } from "../groups/lifecycle/AdminHandoffSheet";
import { AdvisoryPrompter } from "../groups/lifecycle/advisory";
import type { GroupLifecycle } from "../groups/lifecycle/disband";
import { leaveTitle } from "../groups/lifecycle/presentation";
import { useLeaveFlow } from "../groups/lifecycle/useLeaveFlow";

export interface Departure {
  id: string;
  action: "leave" | "delete";
  lifecycle: GroupLifecycle;
}

/** The list follows MDK's windows by itself: there is nothing to read again. */
const nothingToRefresh = async () => {};

export function ChatDeparture({
  scopeId,
  departure,
  onBusy,
  onDone,
}: {
  scopeId: string;
  departure: Departure;
  /** Whether the chat is being left or deleted now. */
  onBusy: (busy: boolean) => void;
  /** Nothing more is asked or under way. */
  onDone: () => void;
}) {
  const t = useT();
  const { navigation } = useApp();
  const { id, action, lifecycle } = departure;
  const prompter = useMemo(() => new AdvisoryPrompter(), []);
  const flow = useLeaveFlow(scopeId, id, {
    prompter,
    refresh: nothingToRefresh,
    // The details of a chat that was left close; those of another chat stay.
    onLeft: () => {
      const { section, items } = navigation.state();
      if (section === "chats" && items.chats === id) navigation.setDetails(false);
    },
  });

  // Once, after the flow is shown: a first mount that React undoes does not start it.
  useEffect(() => {
    const start = setTimeout(() => (action === "leave" ? void flow.prepareLeave() : flow.requestDelete(lifecycle)));
    return () => clearTimeout(start);
  }, []);

  const { step, progress } = flow;
  const busy = useLatest(onBusy);
  const done = useLatest(onDone);
  const began = useRef(false);
  useEffect(() => busy.current(progress !== null), [busy, progress]);
  useEffect(() => {
    if (step !== null || progress !== null) began.current = true;
    else if (began.current) done.current();
  }, [done, step, progress]);

  switch (step?.type) {
    case "confirmLeave":
      return (
        <ConfirmDialog
          title={leaveTitle(step.subject)}
          message={t("chats.leave-message")}
          action={{ label: t("chats.menu-leave"), destructive: true }}
          onConfirm={() => void flow.confirmLeave()}
          onClose={flow.dismiss}
          data-testid="leave-confirm"
        />
      );
    case "confirmDelete":
      return (
        <ConfirmDialog
          title={t("chats.delete-title")}
          message={t("chats.delete-message")}
          action={{ label: t("chats.action-delete"), destructive: true }}
          onConfirm={() => void flow.confirmDelete()}
          onClose={flow.dismiss}
          data-testid="delete-confirm"
        />
      );
    case "handoff":
      return (
        <AdminHandoffSheet
          subject={step.subject}
          candidates={step.candidates}
          disabled={progress !== null}
          onConfirm={(successor) => void flow.confirmHandoff(successor)}
          onClose={flow.dismiss}
        />
      );
    case "alert":
      return (
        <ConfirmDialog
          title={step.alert.title}
          message={step.alert.message}
          cancelLabel={t("groupLifecycle.ok")}
          onClose={flow.dismiss}
          data-testid="leave-alert"
        />
      );
    default:
      // A step down before a leave can ask whether to go on.
      return <AdvisoryPrompt prompter={prompter} />;
  }
}
