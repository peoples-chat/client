// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Core/ChatDestructiveActions.swift (ChatConfirmationSubject,
// ChatLocalDeleteTarget, ChatAdminHandoffTarget), whitenoise-ios/whitenoise-ios/Conversation/GroupRecoveryView.swift
// (GroupCommitRefusalPresentation), GroupRecoveryModel.swift (hasContent, containsDisplayedOffer) and
// Settings/QuarantinedGroupsViewModel.swift (QuarantinedGroupPresentation)
// The words of leaving, deleting, handing over, recovering and quarantine, decided apart from the screens.
import type {
  GroupCommitRefusedRelay,
  GroupHydrationQuarantineReason,
  GroupMemberDetails,
  GroupRecoveryStatus,
  GroupRejoinInvitation,
  QuarantinedGroup,
} from "../../../backend/backend";
import { t } from "../../../i18n";
import type { GroupLifecycle } from "./disband";

/**
 * How a dialog names the chat it is about. Four sentences, not one with a name dropped in: a placeholder such as "Unnamed
 * group" reads as a name in a list but as noise in a sentence.
 */
export type ConfirmationSubject =
  | { type: "namedGroup"; name: string }
  | { type: "unnamedGroup" }
  | { type: "directChat"; peerName: string }
  | { type: "unnamedChat" };

/** From the group's own name; without one, the roster decides, as MDK's conversation kind does. */
export function confirmationSubject<Member extends Pick<GroupMemberDetails, "isSelf">>(
  name: string,
  members: Member[],
  peerName: (member: Member) => string | null,
): ConfirmationSubject {
  const own = name.trim();
  if (own !== "") return { type: "namedGroup", name: own } as const;
  const others = members.filter((member) => !member.isSelf);
  if (others.length > 1) return { type: "unnamedGroup" } as const;
  const [peer] = others;
  const named = peer ? peerName(peer)?.trim() : undefined;
  return named ? ({ type: "directChat", peerName: named } as const) : ({ type: "unnamedChat" } as const);
}

export const isGroup = (subject: ConfirmationSubject) => subject.type === "namedGroup" || subject.type === "unnamedGroup";

export function leaveTitle(subject: ConfirmationSubject): string {
  switch (subject.type) {
    case "namedGroup":
      return t("groupLifecycle.leave-title-named", { name: subject.name });
    case "unnamedGroup":
      return t("groupLifecycle.leave-title-group");
    case "directChat":
      return t("groupLifecycle.leave-title-direct", { name: subject.peerName });
    case "unnamedChat":
      return t("groupLifecycle.leave-title-chat");
  }
}

/** A direct chat is not a group, and is not told it stops receiving messages "from this group". */
export function leaveMessage(subject: ConfirmationSubject, requiresSelfDemote: boolean): string {
  if (isGroup(subject)) {
    return t(requiresSelfDemote ? "groupLifecycle.leave-message-group-demote" : "groupLifecycle.leave-message-group");
  }
  return t(requiresSelfDemote ? "groupLifecycle.leave-message-chat-demote" : "groupLifecycle.leave-message-chat");
}

/** The row's own words: a group is left as a group. */
export const leaveLabel = (subject: ConfirmationSubject) =>
  t(isGroup(subject) ? "groupLifecycle.leave-group" : "groupLifecycle.leave-chat");

export function localDeleteTitle(subject: ConfirmationSubject): string {
  if (subject.type === "namedGroup") return t("groupLifecycle.delete-title-named", { name: subject.name });
  if (subject.type === "directChat") return t("groupLifecycle.delete-title-direct", { name: subject.peerName });
  return t("groupLifecycle.delete-title-other");
}

/** Nobody can add the account again to a group that is ending or has ended: only the plain wording is true then. */
export const localDeleteMessage = (lifecycle: GroupLifecycle) =>
  t(lifecycle === "active" ? "groupLifecycle.delete-message-active" : "groupLifecycle.delete-message-ended");

export const handoffExplanation = (subject: ConfirmationSubject) =>
  subject.type === "namedGroup"
    ? t("groupLifecycle.handoff-named", { name: subject.name })
    : t("groupLifecycle.handoff-other");

/** One candidate is no choice: it is chosen. From two on nothing is, so that a stray Return picks nobody. */
export const preselectedSuccessor = <Candidate extends { memberIdHex: string }>(candidates: Candidate[]) =>
  candidates.length === 1 ? (candidates[0]?.memberIdHex ?? null) : null;

const foldedName = (name: string) => name.normalize("NFC").trim().toLocaleLowerCase();

/**
 * The second line under each successor (5.3.23): none, unless another candidate has the same name; then the short key
 * tells them apart.
 */
export function successorSubtitles<Candidate extends { npub: string }>(
  candidates: readonly Candidate[],
  nameOf: (candidate: Candidate) => string,
): (string | undefined)[] {
  const counts = new Map<string, number>();
  for (const candidate of candidates) {
    const name = foldedName(nameOf(candidate));
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return candidates.map((candidate) =>
    (counts.get(foldedName(nameOf(candidate))) ?? 0) > 1 ? shortId(candidate.npub) : undefined,
  );
}

/** The host of a relay's address, or null when it is none. */
export function relayHost(url: string): string | null {
  try {
    const host = new URL(url).hostname;
    return host === "" ? null : host;
  } catch {
    return null;
  }
}

/** Relays that refused one of the account's confirmed changes for good. */
export function refusalMessage(refused: Pick<GroupCommitRefusedRelay, "relayUrl" | "cause">[]): string {
  const tooLarge = refused.length > 0 && refused.every((relay) => relay.cause === "tooLarge");
  const host = refused.length === 1 && refused[0] ? relayHost(refused[0].relayUrl) : null;
  if (host !== null) {
    return t(tooLarge ? "groupLifecycle.refused-one-large" : "groupLifecycle.refused-one", { host });
  }
  return t(tooLarge ? "groupLifecycle.refused-many-large" : "groupLifecycle.refused-many", { count: refused.length });
}

/** Whether the recovery status has anything to show. The history notices are the safety area's. */
export const recoveryNeedsAttention = (status: GroupRecoveryStatus | null) =>
  status !== null &&
  (status.rejoinInvitations.length > 0 ||
    status.automaticRecoveryFailed ||
    status.pendingReinvites > 0 ||
    status.failedReinvites > 0);

/** A decision is taken only on an offer exactly as it is shown now. */
export const containsDisplayedOffer = (offer: GroupRejoinInvitation, status: GroupRecoveryStatus) =>
  status.rejoinInvitations.some(
    (shown) =>
      shown.welcomeIdHex === offer.welcomeIdHex &&
      shown.localStateToken === offer.localStateToken &&
      shown.welcomerAccountIdHex === offer.welcomerAccountIdHex &&
      shown.epoch === offer.epoch,
  );

export interface QuarantineReason {
  title: string;
  guidance: string;
  /** False when MDK's retry cannot clear it: Retry is not offered. */
  allowsRetry: boolean;
}

export function quarantineReason(reason: GroupHydrationQuarantineReason): QuarantineReason {
  return {
    title: t(`groupLifecycle.reason-${reason}`),
    guidance: t(`groupLifecycle.reason-${reason}-guidance`),
    allowsRetry: reason !== "rewindRestoreFailed" && reason !== "unsupportedCiphersuite",
  };
}

export const sortedQuarantined = (groups: QuarantinedGroup[]) =>
  [...groups].sort((one, other) => (one.groupIdHex < other.groupIdHex ? -1 : one.groupIdHex > other.groupIdHex ? 1 : 0));

/** As `IdentityFormatter.short`. */
export const shortId = (hex: string) => (hex.length > 16 ? `${hex.slice(0, 8)}…${hex.slice(-8)}` : hex);
