// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/NewChatFlowViewModel.swift (NewGroupPresentation,
// shouldAutoSelectResolved), Recipients/RecipientSelection.swift, Group/AddMembersPresentation.swift (canCreate, stage)
// and Group/GroupRetentionPresentation.swift (presetSeconds, label) in the same folder
// The rules of a new group, without a screen. Who could not be added is said by ../memberResolution.
import { currentLanguage, t } from "../../../i18n";
import { durationText } from "../../chats/groupSystem";
import { groupName } from "../../chats/text";
import { multilineText } from "../../onboarding/sanitize";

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
