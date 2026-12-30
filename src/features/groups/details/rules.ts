// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/GroupMemberOrdering.swift,
// GroupManagementPresentation.swift (memberActions, canSelfDemote), GroupRetentionPresentation.swift,
// GroupMemberRow.swift (GroupMemberDetailsPresentation), GroupDetailsViewModel.swift (canSaveGroupInfo, actionMessage,
// publishMessage), GroupDetailsView.swift (validatedGroupName, normalizedGroupDescriptionForUpdate, canInviteMembers),
// AddMembersPresentation.swift (excludedInviteAccountIds, existingMemberMessage, canInvite) and
// whitenoise-ios/whitenoise-ios/Recipients/GroupMemberOutcomePresentation.swift (GroupMembersUnavailableError),
// whitenoise-ios/whitenoise-ios/Conversation/ConversationViewModel.swift (canEditGroup, applyOptimisticAdminStatus)
// The rules of a group's details, without a screen.
import {
  commandErrorOf,
  type GroupConversationSnapshot,
  type GroupManagementState,
  type GroupMemberActionState,
  type GroupMemberDetails,
  type GroupRecord,
  type SendSummary,
} from "../../../backend/backend";
import { t } from "../../../i18n";
import type { ProfilePhoto } from "../../onboarding/service";
import { personLines, usableName } from "../../people/identity";
import { shownName } from "../../profile/nicknames";
import { normalizedDescription, normalizedName, retentionLabel } from "../new/rules";
import { advisoryDeclinedMessage, GroupChangeAdvisoryDeclined } from "../lifecycle/advisory";

// Members

/** So many are shown before See all. */
export const previewCount = 6;

type Named = Pick<GroupMemberDetails, "displayName" | "npub" | "memberIdHex">;

/** What the account calls them, or the name the group's details have; null when neither is known. */
export const ownName = (member: Pick<GroupMemberDetails, "displayName" | "memberIdHex">) =>
  shownName(member.memberIdHex.toLowerCase(), usableName(member.displayName));

/**
 * What a member is called: what the account calls them, then the directory's name, then the profile this device knows
 * (`known`, by lowercase id), then a short key: the order of every name shown (`shownName`).
 */
export function memberName(member: Named, known?: ReadonlyMap<string, string>): string {
  const name = ownName(member) ?? usableName(known?.get(member.memberIdHex.toLowerCase()));
  return personLines(name, member.npub).title;
}

const folded = (value: string) =>
  value.trim().normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase();

/** You first, then admins, then everyone by name; the id keeps equal names in place. */
export function orderedMembers<Member extends Pick<GroupMemberDetails, "isSelf" | "isAdmin" | "memberIdHex">>(
  members: readonly Member[],
  nameOf: (member: Member) => string,
): Member[] {
  const names = new Map(members.map((member) => [member.memberIdHex, folded(nameOf(member))]));
  return [...members].sort((left, right) => {
    if (left.isSelf !== right.isSelf) return left.isSelf ? -1 : 1;
    if (left.isAdmin !== right.isAdmin) return left.isAdmin ? -1 : 1;
    const leftName = names.get(left.memberIdHex) ?? "";
    const rightName = names.get(right.memberIdHex) ?? "";
    if (leftName !== rightName) return leftName < rightName ? -1 : 1;
    const leftId = left.memberIdHex.toLowerCase();
    const rightId = right.memberIdHex.toLowerCase();
    return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
  });
}

/** By name, ignoring case and accents, or by the start of the npub. */
export function filteredMembers<Member extends Pick<GroupMemberDetails, "npub">>(
  members: readonly Member[],
  query: string,
  nameOf: (member: Member) => string,
): Member[] {
  const needle = folded(query);
  if (needle === "") return [...members];
  return members.filter(
    (member) => folded(nameOf(member)).includes(needle) || member.npub.toLowerCase().startsWith(needle),
  );
}

/** Everything while searching or expanded, else the first few. */
export function visibleMembers<Member>(members: readonly Member[], is: { searching: boolean; expanded: boolean }): Member[] {
  if (is.searching || is.expanded || members.length <= previewCount) return [...members];
  return members.slice(0, previewCount);
}

export type MemberAction = "promote" | "demote" | "selfDemote" | "remove";

export function canSelfDemote(state: GroupManagementState | null): boolean {
  return state !== null && state.isSelfAdmin && !state.isLastAdmin;
}

/** What the account may do with one member, in the order White Noise offers it. */
export function memberActions(action: GroupMemberActionState | undefined, state: GroupManagementState | null): MemberAction[] {
  if (!action) return [];
  const actions: MemberAction[] = [];
  if (action.canPromote) actions.push("promote");
  if (action.canDemote) actions.push("demote");
  if (action.isSelf && canSelfDemote(state)) actions.push("selfDemote");
  if (action.canRemove) actions.push("remove");
  return actions;
}

export const actionStateOf = (state: GroupManagementState | null, memberIdHex: string) =>
  state?.memberActions.find((action) => action.memberIdHex.toLowerCase() === memberIdHex.toLowerCase());

export function isDisbandingOrDisbanded(group: GroupRecord, state: GroupManagementState | null): boolean {
  return group.disbanding || group.disbanded || state?.disbanding === true || state?.lifecycleState === "disbanded";
}

/**
 * Whether the account may change the group's name, picture and timer (GroupDetailsView's isAdmin: the conversation's
 * canEditGroup, while the group is not ending). MDK's selector (marmot-app conversation_presentation/capabilities.rs)
 * gives `can_edit_group` and `can_invite` the same value, `manage`: an admin who is an active member of a group that is
 * not ending and can be recovered. The back end reads the group's state through that selector, so `canInvite` is
 * `canEditGroup`: an admin whose leave is pending, whose invitation is pending, or whose group is unrecoverable may not.
 */
export const canEditGroup = (group: GroupRecord, state: GroupManagementState | null) =>
  state?.canInvite === true && !isDisbandingOrDisbanded(group, state);

/** The Step Down row is shown to who may edit the group, and to who has to step down before leaving. */
export const showsSelfDemote = (group: GroupRecord, state: GroupManagementState | null) =>
  canEditGroup(group, state) || state?.requiresSelfDemoteBeforeLeave === true;

/**
 * The group as it will be once a member is made or no longer an admin, shown while the change is published
 * (ConversationViewModel's applyOptimisticAdminStatus). What MDK answers, or a new read after a failure, replaces it.
 */
export function withAdminStatus(snapshot: GroupConversationSnapshot, memberIdHex: string, isAdmin: boolean) {
  const id = memberIdHex.toLowerCase();
  const same = (other: string) => other.toLowerCase() === id;
  const { group, members } = snapshot.details;
  const admins = isAdmin
    ? group.admins.some(same)
      ? group.admins
      : [...group.admins, memberIdHex]
    : group.admins.filter((admin) => !same(admin));
  const details = {
    ...snapshot.details,
    group: { ...group, admins },
    members: members.map((member) => (same(member.memberIdHex) ? { ...member, isAdmin } : member)),
  };
  const state = { ...snapshot.managementState };
  const self = same(state.myAccountIdHex);
  if (self) {
    state.isSelfAdmin = isAdmin;
    // MDK's `manage` is an admin's (capabilities.rs): who steps down manages nothing, nor anybody, any more.
    state.canInvite = state.canInvite && isAdmin;
  }
  state.memberActions = state.memberActions.map((action) => {
    if (same(action.memberIdHex)) {
      return {
        ...action,
        isAdmin,
        canPromote: state.isSelfAdmin && !action.isSelf && !isAdmin,
        canDemote: state.isSelfAdmin && !action.isSelf && isAdmin,
      };
    }
    return self && !isAdmin ? { ...action, canRemove: false, canPromote: false, canDemote: false } : action;
  });
  state.isLastAdmin = state.isSelfAdmin && admins.length <= 1;
  state.requiresSelfDemoteBeforeLeave = state.isSelfAdmin;
  state.canLeave = !state.requiresSelfDemoteBeforeLeave && !state.leaveRequestPending;
  return { details, managementState: state } as GroupConversationSnapshot;
}

// Adding people (AddMembersPresentation.swift)

/** The Add members row: for who may invite, while the group is not ending (GroupDetailsView's canInviteMembers). */
export const canInviteMembers = (group: GroupRecord, state: GroupManagementState | null) =>
  state?.canInvite === true && !isDisbandingOrDisbanded(group, state);

/** Never offered in the picker: oneself and who is in the group already (excludedInviteAccountIds). */
export function excludedInviteAccountIds(selfIdHex: string, members: readonly Pick<GroupMemberDetails, "memberIdHex">[]) {
  const ids = [selfIdHex, ...members.map(({ memberIdHex }) => memberIdHex)];
  return [...new Set(ids.map((id) => id.trim().toLowerCase()).filter((id) => id !== ""))];
}

/** Why somebody who was named cannot be chosen (excludedMessage, selfRecipientMessage, existingMemberMessage). */
export const excludedInviteMessage = (selfIdHex: string, accountIdHex: string) =>
  accountIdHex.trim().toLowerCase() === selfIdHex.trim().toLowerCase()
    ? t("people.self")
    : t("groupDetails.already-member");

/** Invite: somebody is chosen and no invite is on its way (canInvite). */
export const canInvite = (is: { chosen: number; inviting: boolean }) => !is.inviting && is.chosen > 0;

/**
 * Nobody who was asked for could be added: MDK published nothing (GroupMemberOutcomePresentation.swift's
 * GroupMembersUnavailableError). The message names who and why.
 */
export class MembersUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MembersUnavailable";
  }
}

// Name, description and picture

/** A rename has to keep a name: an empty one would blank the group's for everyone. Null when it would. */
export function validatedGroupName(draft: string): string | null {
  const name = normalizedName(draft);
  return name === "" ? null : name;
}

/** Empty removes the description. */
export const descriptionForUpdate = (draft: string) => normalizedDescription(draft) ?? "";

export type ImageEdit =
  | { type: "unchanged" }
  | { type: "replaced"; photo: ProfilePhoto }
  | { type: "removed" };

/** Removing a picture the group does not have changes nothing. */
export const removing = (hasCurrentImage: boolean): ImageEdit =>
  hasCurrentImage ? { type: "removed" } : { type: "unchanged" };

export interface InfoDraft {
  name: string;
  description: string;
  image: ImageEdit;
}

export function infoTextChanged(draft: InfoDraft, group: Pick<GroupRecord, "name" | "description">): boolean {
  return (
    (validatedGroupName(draft.name) ?? "") !== normalizedName(group.name) ||
    descriptionForUpdate(draft.description) !== descriptionForUpdate(group.description)
  );
}

export function canSaveInfo(draft: InfoDraft, group: Pick<GroupRecord, "name" | "description">, busy: boolean): boolean {
  if (busy) return false;
  const textChanged = infoTextChanged(draft, group);
  if (textChanged && validatedGroupName(draft.name) === null) return false;
  return textChanged || draft.image.type !== "unchanged";
}

// Disappearing messages

export const presetSeconds = [0, 30, 5 * 60, 3600, 8 * 3600, 86_400, 7 * 86_400, 30 * 86_400];
export const minCustomSeconds = 30;
export const maxCustomSeconds = 365 * 86_400;

export const timerLabel = retentionLabel;

/** Turning a timer on or shortening it deletes what is older at once, so it is asked first. */
export function requiresPruneConfirmation(currentSeconds: number, newSeconds: number): boolean {
  if (newSeconds <= 0) return false;
  return currentSeconds === 0 || newSeconds < currentSeconds;
}

export const customUnits = ["seconds", "minutes", "hours", "days", "weeks"] as const;
export type CustomUnit = (typeof customUnits)[number];

export const secondsPerUnit: Record<CustomUnit, number> = {
  seconds: 1,
  minutes: 60,
  hours: 3600,
  days: 86_400,
  weeks: 7 * 86_400,
};

/** Null for what is not a whole number above zero, or outside the bounds. */
export function customSeconds(value: string, unit: CustomUnit): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const amount = Number(trimmed);
  if (amount <= 0) return null;
  const seconds = amount * secondsPerUnit[unit];
  return Number.isSafeInteger(seconds) && seconds >= minCustomSeconds && seconds <= maxCustomSeconds ? seconds : null;
}

/** The largest unit that divides the timer; empty when it is off. */
export function customDraft(seconds: number): { value: string; unit: CustomUnit } {
  if (seconds <= 0) return { value: "", unit: "minutes" };
  for (const unit of [...customUnits].reverse()) {
    if (seconds % secondsPerUnit[unit] === 0) return { value: String(seconds / secondsPerUnit[unit]), unit };
  }
  return { value: String(seconds), unit: "seconds" };
}

// What came of a change

export function publishMessage(summary: SendSummary): string {
  if (summary.acceptDisposition === "acceptedPending") return t("groupDetails.accepted-pending");
  if (summary.acceptDisposition === "completionUnknown") return t("groupDetails.completion-unknown");
  if (summary.published <= 0) return t("groupDetails.saved-locally");
  return t("groupDetails.published", { count: summary.published });
}

/** Why a change of members, admins or the group was refused, where White Noise says it its own way; else null. */
export function actionMessage(error: unknown): string | null {
  if (error instanceof GroupChangeAdvisoryDeclined) return advisoryDeclinedMessage(error.advisory);
  if (error instanceof MembersUnavailable) return error.message;
  switch (commandErrorOf(error)?.code) {
    case "NotGroupAdmin":
      return t("groupDetails.not-admin");
    case "AdminCannotSelfRemove":
      return t("groupDetails.admin-self-remove");
    case "WouldRemoveLastAdmin":
      return t("groupDetails.last-admin");
    case "MemberNotInGroup":
      return t("groupDetails.not-member");
    case "AlreadyAdmin":
      return t("groupDetails.already-admin");
    case "NotAdmin":
      return t("groupDetails.not-an-admin");
    case "GroupDisbanding":
      return t("groupDetails.ending");
    default:
      return null;
  }
}
