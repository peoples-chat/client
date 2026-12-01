// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Core/GroupDisband.swift
// Ending a group for everybody: where it stands on the way, whether the account may end it, and how each outcome is worded.
// Every screen asks here whether a group is over.
import { commandErrorOf, type DisbandFailureReason, type DisbandRequest, type GroupManagementState, type GroupRecord } from "../../../backend/backend";
import { t, userFacingError } from "../../../i18n";

/**
 * Whether a group can be used. A request to end it stops everything at once (`ending`), also one of another admin; it is
 * `ended` when the last change arrived.
 */
export type GroupLifecycle = "active" | "ending" | "ended";

export function groupLifecycle(state: Pick<GroupManagementState, "lifecycleState" | "disbanding">): GroupLifecycle {
  if (state.lifecycleState === "disbanded") return "ended";
  return state.disbanding ? "ending" : "active";
}

/** What stands in the place of the composer. */
export function composerNotice(lifecycle: GroupLifecycle): string | null {
  if (lifecycle === "active") return null;
  return lifecycle === "ending" ? t("groupLifecycle.ending-notice") : t("groupLifecycle.ended-notice");
}

/** The badge of a row. A group that has ended says so in its preview line instead. */
export const endingBadge = (lifecycle: GroupLifecycle) => (lifecycle === "ending" ? t("groupLifecycle.ending") : null);

/** How the end reads in the place of a message, in the timeline and in a row. */
export const endedText = () => t("groupLifecycle.ended");

export interface GroupDisbandState {
  lifecycle: GroupLifecycle;
  isSelfAdmin: boolean;
  canDisband: boolean;
  /** One change more, on the way to the end. */
  canEnableDisbanding: boolean;
  /** Members whose app does not know that groups end. */
  blockerCount: number;
  /** The account's own, while it waits or after it failed. */
  request: DisbandRequest | null;
}

const isFailure = (request: DisbandRequest | null) => request?.type === "failed";

/**
 * Either of the two may know of a request first. A failure wins over a request that waits: it is the later fact, and the
 * one the user has to dismiss.
 */
export function disbandState(
  state: Pick<
    GroupManagementState,
    | "lifecycleState"
    | "disbanding"
    | "isSelfAdmin"
    | "canDisband"
    | "canEnableDisbanding"
    | "disbandingBlockers"
    | "disbandRequest"
  >,
  group?: Pick<GroupRecord, "disbanding" | "disbanded" | "disbandRequest">,
): GroupDisbandState {
  const requests = [state.disbandRequest, group?.disbandRequest ?? null];
  return {
    lifecycle: group?.disbanded
      ? "ended"
      : groupLifecycle({ ...state, disbanding: state.disbanding || (group?.disbanding ?? false) }),
    isSelfAdmin: state.isSelfAdmin,
    canDisband: state.canDisband,
    canEnableDisbanding: state.canEnableDisbanding,
    blockerCount: state.disbandingBlockers.length,
    request: requests.find(isFailure) ?? requests.find((request) => request !== null) ?? null,
  };
}

export type GroupDisbandStatus =
  | { type: "none" }
  /** Everything but reading is off. */
  | { type: "pending" }
  /** The user dismisses it. */
  | { type: "failed"; reason: DisbandFailureReason }
  | { type: "disbanded" };

/** A failure is told also while the group still reads as ending: it is what is left for the user to do. */
export function disbandStatus({ lifecycle, request }: GroupDisbandState): GroupDisbandStatus {
  if (lifecycle === "ended") return { type: "disbanded" };
  if (request?.type === "failed") return { type: "failed", reason: request.reason };
  return lifecycle === "ending" ? { type: "pending" } : { type: "none" };
}

/** Whether ending would do anything now. */
export const canEndGroup = (state: GroupDisbandState) =>
  state.isSelfAdmin && state.lifecycle === "active" && (state.canDisband || state.canEnableDisbanding);

/** Wider, on purpose: an admin held back by others' apps sees the action disabled, with the reason. */
export const showsEndGroup = (state: GroupDisbandState) =>
  state.isSelfAdmin && state.lifecycle === "active" && state.request === null;

export const reportsRequest = (state: GroupDisbandState) => state.lifecycle !== "active" || state.request !== null;

/**
 * The state with the request `disbandGroup` answered, until the group's own state has one: MDK accepts before the group's
 * state follows, and the action must not be offered again meanwhile.
 */
export function mergingRequest(state: GroupDisbandState, accepted: DisbandRequest | null): GroupDisbandState {
  if (accepted === null || reportsRequest(state)) return state;
  return {
    ...state,
    // A request that was refused ends nothing.
    lifecycle: isFailure(accepted) ? state.lifecycle : "ending",
    canDisband: false,
    canEnableDisbanding: false,
    request: accepted,
  };
}

/** Why an admin cannot end the group, when it is what they can do something about. */
export function blockerMessage(state: GroupDisbandState): string | null {
  const blocked = state.isSelfAdmin && state.lifecycle === "active" && !canEndGroup(state) && state.blockerCount > 0;
  return blocked ? updateRequired(state.blockerCount) : null;
}

const updateRequired = (count: number) => t("groupLifecycle.end-update-required", { count });

export const disbandFailureMessage = (reason: DisbandFailureReason) =>
  reason === "noLongerAdmin" ? t("groupLifecycle.end-no-longer-admin") : t("groupLifecycle.end-no-longer-member");

export function endGroupErrorMessage(error: unknown): string {
  const failure = commandErrorOf(error);
  switch (failure?.code) {
    case "DisbandingUnsupportedMembers":
      return updateRequired(failure.memberIdsHex.length);
    case "DisbandingNotEnabled":
      return t("groupLifecycle.end-not-ready");
    case "GroupDisbanding":
      return t("groupLifecycle.ending-notice");
    default:
      return userFacingError(error);
  }
}
