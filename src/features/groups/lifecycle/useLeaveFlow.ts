// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Core/WorkspaceState+Groups.swift (prepareChatLeave,
// presentChatLeaveDecision, reportLeaveBlocker, resolveLastAdminLeaveBlock, confirmChatAdminHandoff, confirmChatLeave,
// requestChatLocalDelete, confirmChatLocalDelete, deleteGroupLocally) and whitenoise-mac/whitenoise-mac/Models/
// MessengerModels.swift (GroupMemberItem.areInRosterOrder, for the hand-over list)
// Leaving a group from its details: the question first, a successor for a last admin, the deletion for one who is alone.
import { useCallback, useEffect, useRef, useState } from "react";
import { useApp, useSession } from "../../../app/context";
import type { GroupConversationSnapshot, GroupMemberDetails } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { t } from "../../../i18n";
import { wasLeft } from "../../people/useDirectChat";
import { memberName, orderedMembers } from "../details/rules";
import {
  type AdvisoryPrompter,
  advisoryDeclinedMessage,
  advisoryTitle,
  GroupChangeAdvisoryDeclined,
  type GroupChangeConsents,
  performGroupChange,
} from "./advisory";
import type { LifecycleAlert } from "./endGroup";
import type { GroupLifecycle } from "./disband";
import {
  adminHandoffCandidates,
  lastAdminResolution,
  leaveBlocker,
  leaveBlockerMessage,
  leaveChat,
  leaveStateOf,
  shouldSelfDemoteBeforeLeave,
} from "./leave";
import { type ConfirmationSubject, confirmationSubject } from "./presentation";

export type LeaveStep =
  | { type: "confirmLeave"; subject: ConfirmationSubject; requiresSelfDemote: boolean }
  | { type: "handoff"; subject: ConfirmationSubject; candidates: GroupMemberDetails[] }
  | { type: "confirmDelete"; subject: ConfirmationSubject; lifecycle: GroupLifecycle }
  | { type: "alert"; alert: LifecycleAlert };

export type LeaveProgress = "preparing" | "leaving" | "handingOff" | "removing" | null;

export const subjectOf = ({ details }: GroupConversationSnapshot) =>
  confirmationSubject(details.group.name, details.members, memberName);

const tryAgain = (title: string): LeaveStep => ({ type: "alert", alert: { title, message: t("groupLifecycle.try-again") } });

export interface LeaveFlow {
  step: LeaveStep | null;
  progress: LeaveProgress;
  dismiss: () => void;
  /** Leave was pressed: the group is read again, and what it says decides the next step. */
  prepareLeave: () => Promise<void>;
  requestDelete: (lifecycle: GroupLifecycle) => void;
  confirmLeave: () => Promise<void>;
  confirmHandoff: (successor: GroupMemberDetails) => Promise<void>;
  confirmDelete: () => Promise<void>;
}

export function useLeaveFlow(
  scopeId: string,
  groupIdHex: string,
  {
    prompter,
    refresh,
    showSteppedDown,
    onLeft,
  }: {
    prompter: AdvisoryPrompter;
    refresh: () => Promise<void>;
    /** Shows the account no longer an admin while its step down before leaving is published. */
    showSteppedDown?: () => void;
    /** What follows a leave; the details close by default. */
    onLeft?: () => void;
  },
): LeaveFlow {
  const backend = useBackend();
  const { commands } = backend;
  const { navigation } = useApp();
  const { activeAccountRef } = useSession();
  const [step, setStep] = useState<LeaveStep | null>(null);
  const [progress, setProgress] = useState<LeaveProgress>(null);
  const shown = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    shown.current = controller;
    return () => controller.abort();
  }, [scopeId, groupIdHex]);

  const isCurrent = () => !shown.current?.signal.aborted;
  const read = useCallback(
    () => unwrap(commands.groupConversationSnapshot(scopeId, groupIdHex)),
    [commands, scopeId, groupIdHex],
  );

  /** The rest of the app is told by the windows; this screen is done with the group. */
  const left = () => (onLeft ? onLeft() : navigation.setDetails(false));

  async function reportBlocker(snapshot: GroupConversationSnapshot) {
    const { managementState: state, details } = snapshot;
    const blocker = leaveBlocker(details.group.selfMembership, state);
    if (blocker === null) return false;
    if (blocker === "pending") {
      await refresh();
      return true;
    }
    if (blocker === "lastAdmin") {
      const subject = subjectOf(snapshot);
      const resolution = lastAdminResolution(state.memberActions);
      if (resolution === "handOffAdmin") {
        const ids = new Set(adminHandoffCandidates(state.memberActions).map((member) => member.memberIdHex));
        // In the roster's order, as the details list them (areInRosterOrder): by the name shown.
        const candidates = orderedMembers(
          details.members.filter((member) => ids.has(member.memberIdHex)),
          (member) => memberName(member),
        );
        setStep({ type: "handoff", subject, candidates });
        return true;
      }
      if (resolution === "deleteLocally") {
        setStep({ type: "confirmDelete", subject, lifecycle: "active" });
        return true;
      }
    }
    setStep({ type: "alert", alert: { title: t("groupLifecycle.leave-failed"), message: leaveBlockerMessage(blocker) } });
    return true;
  }

  async function prepareLeave() {
    if (progress !== null) return;
    setProgress("preparing");
    try {
      const snapshot = await read();
      if (!isCurrent()) return;
      if (await reportBlocker(snapshot)) return;
      setStep({
        type: "confirmLeave",
        subject: subjectOf(snapshot),
        requiresSelfDemote: shouldSelfDemoteBeforeLeave(snapshot.managementState),
      });
    } catch {
      if (isCurrent()) setStep(tryAgain(t("groupLifecycle.leave-failed")));
    } finally {
      if (isCurrent()) setProgress(null);
    }
  }

  async function runLeave(consents: GroupChangeConsents) {
    const signal = shown.current?.signal;
    const result = await leaveChat({
      isCurrent,
      async readState() {
        const { managementState, details } = await read();
        const blocker = leaveBlocker(details.group.selfMembership, managementState);
        return leaveStateOf(managementState, details.group.selfMembership, blocker ? leaveBlockerMessage(blocker) : "");
      },
      // Shown as done before MDK answers (GroupDetailsViewModel.leave's applyOptimisticAdminStatus); read again if not.
      async selfDemote() {
        showSteppedDown?.();
        try {
          return await performGroupChange(backend, scopeId, groupIdHex, { prompter, consents, signal }, () =>
            unwrap(commands.selfDemoteAdmin(scopeId, groupIdHex)),
          );
        } catch (error) {
          if (showSteppedDown && isCurrent()) await refresh();
          throw error;
        }
      },
      leave: () => unwrap(commands.leaveGroup(scopeId, groupIdHex)),
    });
    switch (result.type) {
      case "left":
        left();
        return;
      case "pending":
      case "cancelled":
        if (isCurrent()) await refresh();
        return;
      case "blocked":
        setStep({ type: "alert", alert: { title: t("groupLifecycle.leave-failed"), message: result.message } });
        return;
      case "waited":
        setStep({ type: "alert", alert: { title: result.title, message: result.message } });
        return;
      case "failed":
        await refresh();
        if (isCurrent()) setStep(tryAgain(t("groupLifecycle.leave-failed")));
    }
  }

  /** Whether to step down is read again: it can have changed between the two presses. */
  async function confirmLeave() {
    if (progress !== null) return;
    setStep(null);
    setProgress("leaving");
    try {
      await runLeave(new Set());
    } finally {
      if (isCurrent()) setProgress(null);
    }
  }

  async function confirmHandoff(successor: GroupMemberDetails) {
    if (progress !== null) return;
    setStep(null);
    setProgress("handingOff");
    const consents: GroupChangeConsents = new Set();
    const signal = shown.current?.signal;
    try {
      try {
        await performGroupChange(backend, scopeId, groupIdHex, { prompter, consents, signal }, () =>
          unwrap(commands.promoteAdmin(scopeId, groupIdHex, successor.memberIdHex)),
        );
      } catch (error) {
        if (!isCurrent()) return;
        await refresh();
        // The leave is not tried: the account is still the only admin.
        if (error instanceof GroupChangeAdvisoryDeclined) {
          setStep({
            type: "alert",
            alert: { title: advisoryTitle(error.advisory), message: advisoryDeclinedMessage(error.advisory) },
          });
        } else {
          setStep(tryAgain(t("groupLifecycle.handoff-failed")));
        }
        return;
      }
      if (!isCurrent()) return;
      setProgress("leaving");
      await runLeave(consents);
    } finally {
      if (isCurrent()) setProgress(null);
    }
  }

  function requestDelete(lifecycle: GroupLifecycle) {
    if (progress !== null) return;
    const current = shown.current;
    void read().then(
      (snapshot) => current === shown.current && setStep({ type: "confirmDelete", subject: subjectOf(snapshot), lifecycle }),
      () => current === shown.current && setStep(tryAgain(t("groupLifecycle.delete-failed"))),
    );
  }

  async function confirmDelete() {
    if (progress !== null) return;
    setStep(null);
    setProgress("removing");
    try {
      await unwrap(commands.deleteGroupLocal(scopeId, groupIdHex));
      navigation.closeChat(groupIdHex, activeAccountRef);
    } catch (error) {
      if (isCurrent() && !wasLeft(error)) setStep(tryAgain(t("groupLifecycle.delete-failed")));
    } finally {
      if (isCurrent()) setProgress(null);
    }
  }

  return {
    step,
    progress,
    dismiss: () => setStep(null),
    prepareLeave,
    requestDelete,
    confirmLeave,
    confirmHandoff,
    confirmDelete,
  };
}
