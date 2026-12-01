// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift
// (ConversationInvitePresentation, InviteDeclinePlan)
// What an invitation says and how it is declined, without a screen.
import type { ConversationMessage, GroupManagementState } from "../../../backend/backend";
import { personName } from "../../chats/text";
import { messageKind } from "../../conversation/messages/rules";
import { declineRequiresStepDown } from "../memberResolution";

/** A line about the group is no message: then the invitation is all there is to show. */
export const hasMessage = (messages: readonly ConversationMessage[]) =>
  messages.some(({ timeline }) => {
    const kind = messageKind(timeline);
    return kind !== "groupSystem" && kind !== "control";
  });

/** An account id as it is compared. Null when nobody is recorded as having invited. */
export const inviterId = (raw: string | null | undefined) => raw?.trim().toLowerCase() || null;

/** A name to say who invited, or null for "Someone". */
export const inviterName = (name: string | null | undefined) => personName(name);

export type DeclinePlan =
  | "decline"
  /** MDK treats declining as leaving, so an admin steps down first, which the members see: the user is asked. */
  | "stepDownFirst"
  /** The only admin cannot step down. */
  | "blocked";

export function declinePlan(
  state: Pick<GroupManagementState, "requiresSelfDemoteBeforeLeave" | "isSelfAdmin" | "isLastAdmin"> | null,
): DeclinePlan {
  if (!state?.requiresSelfDemoteBeforeLeave) return "decline";
  if (state.isLastAdmin) return "blocked";
  return declineRequiresStepDown(state) ? "stepDownFirst" : "decline";
}
