// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Core/BlockedLeave.swift and ChatDestructiveActions.swift (policy), and
// whitenoise-ios/whitenoise-ios/Group/BlockedLeave.swift and Chats/ChatLeaveOperation.swift
// Leaving a group: what can be offered, the leave itself, and the leave that cannot finish.
import type { GroupManagementState, SelfMembership } from "../../../backend/backend";
import { hasCode } from "../../../backend/call";
import { t } from "../../../i18n";
import { advisoryDeclinedMessage, advisoryTitle, GroupChangeAdvisoryDeclined } from "./advisory";
import type { GroupLifecycle } from "./disband";

/** What is accepted: the account became the last admin after it asked to leave. MDK never retries or reverses it itself. */
export const isLeaveBlocked = (state: Pick<GroupManagementState, "leaveRequestPending" | "leaveBlocked">) =>
  state.leaveRequestPending && state.leaveBlocked;

export const offersCancelLeave = (
  state: Pick<GroupManagementState, "leaveRequestPending" | "leaveBlocked" | "canCancelLeave">,
) => isLeaveBlocked(state) && state.canCancelLeave;

export type CancelLeaveOutcome =
  | { type: "rejoined" }
  /** The leave finished, or stopped being blocked, since it was read. */
  | { type: "noLongerBlocked" }
  | { type: "cancelled" }
  | { type: "failed"; error: unknown };

/** Cancels, and reads again either way, so that the screen shows what MDK settled on. */
export async function cancelBlockedLeave(
  cancelLeave: () => Promise<unknown>,
  refresh: () => Promise<unknown>,
  signal?: AbortSignal,
): Promise<CancelLeaveOutcome> {
  try {
    await cancelLeave();
  } catch (error) {
    await refresh();
    if (signal?.aborted) return { type: "cancelled" };
    return hasCode(error, "LeaveNotBlocked") ? { type: "noLongerBlocked" } : { type: "failed", error };
  }
  await refresh();
  return { type: "rejoined" };
}

export interface LeaveState {
  membershipEnded: boolean;
  leaveRequestPending: boolean;
  canLeave: boolean;
  requiresSelfDemotion: boolean;
  blockedMessage: string;
}

export type LeaveResult =
  | { type: "left" | "pending" | "failed" | "cancelled" }
  | { type: "blocked"; message: string }
  /** The user chose to wait when the step down was refused. Nothing was published. */
  | { type: "waited"; title: string; message: string };

function settledResult(state: LeaveState): LeaveResult | null {
  if (state.membershipEnded) return { type: "left" };
  return state.leaveRequestPending ? { type: "pending" } : null;
}

/** The state an `isCurrent` scope's `groupConversationSnapshot` is, for the leave. */
export function leaveStateOf(
  state: GroupManagementState,
  membership: SelfMembership,
  blockedMessage: string,
): LeaveState {
  return {
    membershipEnded: membership !== "member",
    leaveRequestPending: state.leaveRequestPending,
    canLeave: canLeave(state),
    requiresSelfDemotion: shouldSelfDemoteBeforeLeave(state),
    blockedMessage,
  };
}

export interface LeaveSteps {
  /** The same account and scope as when it began. */
  isCurrent(): boolean;
  readState(): Promise<LeaveState>;
  /** The step down, through `performGroupChange`. */
  selfDemote(): Promise<unknown>;
  leave(): Promise<unknown>;
}

/** A request that was accepted and an ended membership are told apart, and a failure is read rather than taken as either. */
export async function leaveChat({ isCurrent, readState, selfDemote, leave }: LeaveSteps): Promise<LeaveResult> {
  if (!isCurrent()) return { type: "cancelled" };
  try {
    const state = await readState();
    if (!isCurrent()) return { type: "cancelled" };
    const settled = settledResult(state);
    if (settled) return settled;
    if (!state.canLeave) return { type: "blocked", message: state.blockedMessage };
    if (state.requiresSelfDemotion) {
      await selfDemote();
      if (!isCurrent()) return { type: "cancelled" };
    }
    await leave();
    return isCurrent() ? { type: "left" } : { type: "cancelled" };
  } catch (error) {
    if (!isCurrent()) return { type: "cancelled" };
    if (error instanceof GroupChangeAdvisoryDeclined) {
      return { type: "waited", title: advisoryTitle(error.advisory), message: advisoryDeclinedMessage(error.advisory) };
    }
    // A leave that every relay refused is recorded, yet the state does not say so: only this answer does
    // (whitenoise-mac WorkspaceState+Groups.swift, leaveIsAlreadyPending).
    if (hasCode(error, "LeaveAlreadyRequested")) return { type: "pending" };
    const state = await readState().catch(() => null);
    if (!isCurrent()) return { type: "cancelled" };
    return (state && settledResult(state)) ?? { type: "failed" };
  }
}

type Eligibility = Pick<
  GroupManagementState,
  "canLeave" | "requiresSelfDemoteBeforeLeave" | "leaveRequestPending" | "isLastAdmin"
>;

/** A last admin is asked for too, but its step down would be refused. */
export const shouldSelfDemoteBeforeLeave = (state: Eligibility) =>
  state.requiresSelfDemoteBeforeLeave && !state.isLastAdmin && !state.leaveRequestPending;

/** Counts stepping down first as able to. */
export const canLeave = (state: Eligibility) => state.canLeave || shouldSelfDemoteBeforeLeave(state);

export type LeaveBlocker = "pending" | "lastAdmin" | "unavailable";

/** Null for somebody who is no member: there is nothing left to leave. */
export function leaveBlocker(membership: SelfMembership, state: Eligibility): LeaveBlocker | null {
  if (membership !== "member") return null;
  if (state.leaveRequestPending) return "pending";
  if (canLeave(state)) return null;
  return state.isLastAdmin ? "lastAdmin" : "unavailable";
}

export function leaveBlockerMessage(blocker: LeaveBlocker): string {
  if (blocker === "pending") return t("groupLifecycle.leave-pending");
  return blocker === "lastAdmin" ? t("groupLifecycle.leave-last-admin") : t("groupLifecycle.leave-unavailable");
}

type Member = Pick<GroupManagementState["memberActions"][number], "memberIdHex" | "isSelf" | "isAdmin" | "canPromote">;

/** Whom a last admin may hand the group over to. MDK's own word on the promotion decides. */
export const adminHandoffCandidates = <Candidate extends Member>(members: Candidate[]) =>
  members.filter((member) => !member.isSelf && !member.isAdmin && member.canPromote);

/** Nobody else is in the group, also when the roster is empty. */
export const isSoleRemainingMember = (members: Member[]) => members.every((member) => member.isSelf);

export type LastAdminResolution =
  /** Somebody else can take over, then the account leaves. The group goes on. */
  | "handOffAdmin"
  /** Nobody else is there to be left behind. */
  | "deleteLocally"
  /** Others are there, and none can be made an admin. */
  | "blocked";

export function lastAdminResolution(members: Member[]): LastAdminResolution {
  if (adminHandoffCandidates(members).length > 0) return "handOffAdmin";
  return isSoleRemainingMember(members) ? "deleteLocally" : "blocked";
}

/**
 * What a screen says about leaving beyond the button. A group that is ending or has ended has no leave to explain. Give the
 * lifecycle a screen shows (`GroupEnding.reconciled`): what was read may not have followed an accepted request yet.
 */
export function leaveGuidance(
  membership: SelfMembership,
  state: Eligibility,
  lifecycle: GroupLifecycle,
  resolution: LastAdminResolution,
): string | null {
  if (lifecycle !== "active") return null;
  const blocker = leaveBlocker(membership, state);
  if (blocker === "lastAdmin" && resolution === "handOffAdmin") return t("groupLifecycle.leave-handoff");
  if (blocker === "lastAdmin" && resolution === "deleteLocally") return t("groupLifecycle.leave-delete-instead");
  return blocker && leaveBlockerMessage(blocker);
}

export type DestructiveAction = "leave" | "deleteLocally";

/**
 * Leaving or deleting here, never both: a member who deleted the chat here would go on being written to without anybody
 * knowing. Once the membership ended, a leave that still waits for the group does not hold the deletion back. A group that
 * is ending offers nothing; one that has ended, the deletion.
 */
export function destructiveAction(
  membership: SelfMembership,
  leaveRequestPending: boolean,
  lifecycle: GroupLifecycle = "active",
): DestructiveAction | null {
  if (lifecycle === "ended" || membership !== "member") return "deleteLocally";
  return lifecycle === "ending" || leaveRequestPending ? null : "leave";
}

/** For screens that know the roster: somebody who is alone and cannot leave as the last admin may delete the chat. */
export function destructiveActionFor(
  membership: SelfMembership,
  state: Eligibility,
  lifecycle: GroupLifecycle,
  resolution: LastAdminResolution,
): DestructiveAction | null {
  const action = destructiveAction(membership, state.leaveRequestPending, lifecycle);
  const alone = leaveBlocker(membership, state) === "lastAdmin" && resolution === "deleteLocally";
  return action === "leave" && alone ? "deleteLocally" : action;
}

export type ChatRowStatus =
  | { type: "groupLifecycle"; lifecycle: "ending" | "ended" }
  | { type: "leaving" }
  | { type: "membershipEnded"; membership: Exclude<SelfMembership, "member"> }
  | { type: "pendingInvite" };

/** The one badge of a row. The end of the group outranks the account's own standing, and that outranks the flags. */
export function chatRowStatus(
  membership: SelfMembership,
  leaveRequestPending: boolean,
  pendingConfirmation: boolean,
  lifecycle: GroupLifecycle = "active",
): ChatRowStatus | null {
  if (lifecycle !== "active") return { type: "groupLifecycle", lifecycle };
  if (membership !== "member") return { type: "membershipEnded", membership };
  if (leaveRequestPending) return { type: "leaving" };
  return pendingConfirmation ? { type: "pendingInvite" } : null;
}

/** The words for a leave that was cancelled, or not. `failed` shows with `presentError`. */
export function cancelLeaveMessage(outcome: CancelLeaveOutcome): string | null {
  if (outcome.type === "rejoined") return t("groupLifecycle.cancel-done");
  return outcome.type === "noLongerBlocked" ? t("groupLifecycle.cancel-not-blocked") : null;
}
