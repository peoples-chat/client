// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift
// (ConversationInvitePresentation, InviteDeclinePlan); who is blocked and when "Not in your contacts" shows, after m-request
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

/**
 * Who Block blocks on a request: the other person of a chat of two, else who invited. Null when that is not known, or is
 * the account itself, which has nobody to block. MDK hides a request from somebody blocked.
 */
export function blockTarget({
  direct,
  peerId,
  inviterIdHex,
  ownAccountIdHex,
}: {
  direct: boolean;
  peerId: string | null;
  inviterIdHex: string | null;
  ownAccountIdHex: string;
}): string | null {
  const id = inviterId(direct ? peerId : inviterIdHex);
  return id === null || id === ownAccountIdHex.toLowerCase() ? null : id;
}

/** "Not in your contacts" under the name of a person whose request it is, once it is known that the account does not follow them. */
export const showsNotInContacts = (direct: boolean, following: boolean | null) => direct && following === false;

export function declinePlan(
  state: Pick<GroupManagementState, "requiresSelfDemoteBeforeLeave" | "isSelfAdmin" | "isLastAdmin"> | null,
): DeclinePlan {
  if (!state?.requiresSelfDemoteBeforeLeave) return "decline";
  if (state.isLastAdmin) return "blocked";
  return declineRequiresStepDown(state) ? "stepDownFirst" : "decline";
}
