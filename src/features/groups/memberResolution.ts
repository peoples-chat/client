// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Core/MemberResolutionReport.swift, ChatCreationFailure.swift
// (needsAppUpdateMessage) and AdminInviteDecline.swift (requiresStepDown)
// What a create or an invite did with each person it was asked to add.
import type { GroupManagementState, MemberResolutionOutcome, MemberResolutionStatus } from "../../backend/backend";
import { currentLanguage, t } from "../../i18n";
import { short } from "../settings/account/rules";

/** Why somebody was not added, by what the user can do about it. */
export type SkipReason =
  /** Cannot be sent messages yet: an invitation to the app helps. */
  | "unreachable"
  /** Uses the app, but an outdated one. */
  | "needsAppUpdate"
  /** The relays did not answer. Says nothing about the person; trying again can help. */
  | "incomplete";

/** Somebody who was picked. */
export interface ResolutionRecipient {
  accountIdHex: string;
  title: string;
}

export interface Skipped<Recipient extends ResolutionRecipient = ResolutionRecipient> {
  accountIdHex: string;
  /** `null`: nobody who was picked has this account. */
  recipient: Recipient | null;
  reason: SkipReason;
  /** The recipient's name, or a short form of the account id. */
  title: string;
}

const reasons: Record<MemberResolutionStatus, SkipReason | null> = {
  selected: null,
  missingKeyPackage: "unreachable",
  invalidKeyPackage: "unreachable",
  incompatibleKeyPackage: "unreachable",
  missingInboxRoute: "unreachable",
  obsoleteKeyPackage: "needsAppUpdate",
  incomplete: "incomplete",
};

/** Everybody who was asked for and not added, in the order of the request. */
export function skippedMembers<Recipient extends ResolutionRecipient>(
  outcomes: MemberResolutionOutcome[],
  recipients: Recipient[],
): Skipped<Recipient>[] {
  return outcomes.flatMap(({ accountIdHex, status }) => {
    const reason = reasons[status];
    if (reason === null) return [];
    const id = accountIdHex.toLowerCase();
    const recipient = recipients.find((candidate) => candidate.accountIdHex.toLowerCase() === id) ?? null;
    return [{ accountIdHex, recipient, reason, title: recipient?.title ?? short(accountIdHex) }];
  });
}

/**
 * The ids, in lowercase, of the people to mark in the list and to leave out of the next attempt. Who is outdated is told
 * to update, and who did not answer can be tried again: they are not marked.
 */
export function unreachableRecipientIds(skipped: Skipped[]): Set<string> {
  const marked = skipped.filter(({ reason, recipient }) => reason === "unreachable" && recipient !== null);
  return new Set(marked.map(({ accountIdHex }) => accountIdHex.toLowerCase()));
}

/** Somebody unreachable whom no row of the list can mark. */
export const hasUnnamedUnreachable = (skipped: Skipped[]) =>
  skipped.some(({ reason, recipient }) => reason === "unreachable" && recipient === null);

/** For a group that was created, or people who were invited, without some of those asked for. */
export function notAddedNotice(skipped: Skipped[]): string | null {
  return skipped.length === 0 ? null : t("newGroup.not-added", { names: listed(skipped) });
}

/** For an attempt that changed nothing: what the marks in the list do not say. */
export function nothingAddedMessage(skipped: Skipped[]): string | null {
  const of = (reason: SkipReason) => skipped.filter((member) => member.reason === reason);
  const outdated = of("needsAppUpdate");
  const incomplete = of("incomplete");
  const lines = [
    ...(outdated.length > 0 ? [needsAppUpdateMessage(listed(outdated))] : []),
    ...(incomplete.length > 0 ? [t("newGroup.not-added-retry", { names: listed(incomplete) })] : []),
  ];
  return lines.length === 0 ? null : lines.join(" ");
}

/** For somebody whose app is outdated. */
export const needsAppUpdateMessage = (name: string | null) =>
  name ? t("newGroup.needs-update", { name }) : t("newGroup.needs-update-unnamed");

/**
 * Whether the account has to step down as an admin before it declines an invitation. Ask the user first: the members see
 * it. A last admin cannot step down; there the decline itself says why it is refused.
 */
export const declineRequiresStepDown = (
  state: Pick<GroupManagementState, "requiresSelfDemoteBeforeLeave" | "isSelfAdmin" | "isLastAdmin">,
) => state.requiresSelfDemoteBeforeLeave && state.isSelfAdmin && !state.isLastAdmin;

function listed(skipped: Skipped[]): string {
  const format = new Intl.ListFormat(currentLanguage().locale, { type: "conjunction" });
  return format.format(skipped.map(({ title }) => title));
}
