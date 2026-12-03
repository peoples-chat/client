// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Recipients/GroupMemberOutcomePresentation.swift,
// Recipients/MissingKeyPackageInvitationPresentation.swift, and whitenoise-mac/whitenoise-mac/Core/AdminInviteDecline.swift
// (requiresStepDown)
// Why somebody was not added to a group: the one mapping that creating a group, inviting to one and starting a chat use.
import {
  commandErrorOf,
  type GroupManagementState,
  type MemberResolutionOutcome,
  type MemberResolutionStatus,
} from "../../backend/backend";
import { t } from "../../i18n";

/** Why somebody was not added, by what the user can be told. */
export type NotAddedReason =
  /** Has published nothing an invitation could be sent to: invite them to the app. */
  | "notOnApp"
  /** Uses the app, but an outdated one. */
  | "needsAppUpdate"
  /** What they published cannot be used. */
  | "noCompatibleKey"
  /** Their inbox has no relay that can be used. */
  | "noInbox"
  /** The relays did not answer. Says nothing about the person; trying again can help. */
  | "incomplete";

const reasons: Record<MemberResolutionStatus, NotAddedReason | null> = {
  selected: null,
  missingKeyPackage: "notOnApp",
  obsoleteKeyPackage: "needsAppUpdate",
  incompatibleKeyPackage: "needsAppUpdate",
  invalidKeyPackage: "noCompatibleKey",
  missingInboxRoute: "noInbox",
  incomplete: "incomplete",
};

/** Null for somebody who was added. */
export const notAddedReason = (status: MemberResolutionStatus) => reasons[status];

export type KnownName = (accountIdHex: string) => string | null;

/**
 * `name` is what the person is known by, if by anything. Whatever they have not published, a key package or an inbox
 * relay, is one sentence in the user's words (5.2.8).
 */
export function notAddedMessage(reason: NotAddedReason, name: string | null): string {
  switch (reason) {
    case "notOnApp":
    case "noCompatibleKey":
    case "noInbox":
      return cantGetMessages(name);
    case "needsAppUpdate":
      return needsAppUpdateMessage(name);
    case "incomplete":
      return name ? t("people.lookup-incomplete", { name }) : t("errors.lookup-incomplete");
  }
}

/** For somebody nothing can be sent to yet. */
export const cantGetMessages = (name: string | null) =>
  name ? t("people.cant-get-messages", { name }) : t("errors.cant-get-messages");

/** For somebody whose app is outdated. */
export const needsAppUpdateMessage = (name: string | null) =>
  name ? t("newGroup.needs-update", { name }) : t("newGroup.needs-update-unnamed");

/** A toast stays readable: this many people are named, the others counted. */
const maxListed = 3;

/** Why each of those who were asked for was left out, a line each. Empty when nobody was. */
export function leftOutMessage(outcomes: MemberResolutionOutcome[], knownName: KnownName): string {
  const leftOut = outcomes.flatMap(({ accountIdHex, status }) => {
    const reason = notAddedReason(status);
    return reason === null ? [] : [notAddedMessage(reason, knownName(accountIdHex))];
  });
  const lines = leftOut.slice(0, maxListed);
  const more = leftOut.length - lines.length;
  return [...lines, ...(more > 0 ? [t("newGroup.more-not-added", { count: more })] : [])].join("\n");
}

/** For a group that was created, or people who were invited, without some of them. */
export function leftOutNotice(outcomes: MemberResolutionOutcome[], knownName: KnownName) {
  const count = outcomes.filter(({ status }) => notAddedReason(status) !== null).length;
  if (count === 0) return null;
  const title = t("newGroup.people-not-added", { count });
  return { title, message: leftOutMessage(outcomes, knownName) };
}

/** For a refusal that names somebody with nothing an invitation could be sent to; null for any other error. */
export function missingKeyPackageMessage(error: unknown, knownName: KnownName): string | null {
  const known = commandErrorOf(error);
  if (known?.code !== "MissingKeyPackage") return null;
  return notAddedMessage(known.reason === "obsoleteOnly" ? "needsAppUpdate" : "notOnApp", knownName(known.account));
}

/**
 * Whether the account has to step down as an admin before it declines an invitation. Ask the user first: the members see
 * it. A last admin cannot step down; there the decline itself says why it is refused.
 */
export const declineRequiresStepDown = (
  state: Pick<GroupManagementState, "requiresSelfDemoteBeforeLeave" | "isSelfAdmin" | "isLastAdmin">,
) => state.requiresSelfDemoteBeforeLeave && state.isSelfAdmin && !state.isLastAdmin;
