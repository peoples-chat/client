// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/NewChatFlowViewModel.swift (NewGroupPresentation,
// shouldAutoSelectResolved), Recipients/RecipientSelection.swift, Recipients/GroupMemberOutcomePresentation.swift,
// Recipients/MissingKeyPackageInvitationPresentation.swift, Group/AddMembersPresentation.swift (canCreate, stage) and
// Group/GroupRetentionPresentation.swift (presetSeconds, label) in the same folder
// The rules of a new group, without a screen.
import type { MemberResolutionOutcome } from "../../../backend/backend";
import { currentLanguage, t } from "../../../i18n";
import { durationText } from "../../chats/groupSystem";
import { groupName } from "../../chats/text";
import { multilineText } from "../../onboarding/sanitize";
import { needsAppUpdateMessage } from "../memberResolution";

const maxDescriptionLength = 280;

/** Empty is a group without a name. */
export const normalizedName = (raw: string) => groupName(raw) ?? "";
export const normalizedDescription = (raw: string) => multilineText(raw, maxDescriptionLength);

interface Account {
  accountIdHex: string;
}

const idOf = ({ accountIdHex }: Account) => accountIdHex.trim().toLowerCase();

export const isChosen = (members: readonly Account[], person: Account) =>
  members.some((member) => idOf(member) === idOf(person));

/** In the order they were chosen, each once. */
export const withMember = <Member extends Account>(members: Member[], person: Member): Member[] =>
  isChosen(members, person) ? members : [...members, person];

export const withoutMember = <Member extends Account>(members: Member[], person: Account): Member[] =>
  members.filter((member) => idOf(member) !== idOf(person));

/** A group may start empty when it has a name; without one, nothing would tell it from others in the list. */
export const canCreate = (is: { members: number; name: string; creating: boolean }) =>
  (is.members > 0 || normalizedName(is.name) !== "") && !is.creating;

/** Off, and the lengths of time a new group is offered. Others are set in the group's details. */
export const retentionPresets = [0, 30, 5 * 60, 3600, 8 * 3600, 86_400, 7 * 86_400, 30 * 86_400];

export const retentionLabel = (seconds: number) =>
  seconds === 0 ? t("newGroup.timer-off") : durationText(seconds, currentLanguage().locale);

// Who could not be added

/** A toast stays readable: this many people are named, the others counted. */
const maxListed = 3;

export type KnownName = (accountIdHex: string) => string | null;

export const notOnAppMessage = (name: string | null) =>
  name ? t("newGroup.not-on-app", { name }) : t("newGroup.not-on-app-unnamed");

function outcomeMessage({ accountIdHex, status }: MemberResolutionOutcome, knownName: KnownName): string {
  const name = knownName(accountIdHex);
  switch (status) {
    case "selected":
    case "missingKeyPackage":
      return notOnAppMessage(name);
    case "obsoleteKeyPackage":
    case "incompatibleKeyPackage":
      return needsAppUpdateMessage(name);
    case "invalidKeyPackage":
      return name ? t("newGroup.no-key-package", { name }) : t("errors.key-package-missing");
    case "missingInboxRoute":
      return name ? t("people.no-inbox", { name }) : t("people.no-inbox-unnamed");
    case "incomplete":
      return name ? t("people.incomplete", { name }) : t("people.incomplete-unnamed");
  }
}

/** Why each of those who were asked for was left out, a line each. Empty when nobody was. */
export function leftOutMessage(outcomes: MemberResolutionOutcome[], knownName: KnownName): string {
  const leftOut = outcomes.filter(({ status }) => status !== "selected");
  const lines = leftOut.slice(0, maxListed).map((outcome) => outcomeMessage(outcome, knownName));
  const more = leftOut.length - lines.length;
  return [...lines, ...(more > 0 ? [t("newGroup.more-not-added", { count: more })] : [])].join("\n");
}

/** For a group that was created without some of them. */
export function leftOutNotice(outcomes: MemberResolutionOutcome[], knownName: KnownName) {
  const count = outcomes.filter(({ status }) => status !== "selected").length;
  if (count === 0) return null;
  const title = t("newGroup.people-not-added", { count });
  return { title, message: leftOutMessage(outcomes, knownName) };
}
