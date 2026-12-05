// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/BlockedUsersModel.swift (BlockedUsersPresentation),
// Settings/BlockUserSection.swift (BlockReportFollowUp), Group/ModerationReport.swift (MessageModerationPolicy),
// Group/GroupModerationView.swift (ReportPresentation, ReportSubmissionPlan) and Core/HistoryNotices.swift, and
// whitenoise-mac/whitenoise-mac/Features/Safety/MessageModerationEligibility.swift
// What blocking, reporting and the notices decide, without a screen.
import type {
  BlockedUser,
  ConversationHeader,
  HistoryNotice,
  HistoryNoticeCause,
  ReportReason,
  SendSummary,
  TimelineMessageRecord,
} from "../../backend/backend";
import type { Translate } from "../../i18n";

/** How far a send went that MDK finished. */
export type SendAcceptDisposition = SendSummary["acceptDisposition"];

/** In the order of the sheet's picker. */
export const reportReasons: readonly ReportReason[] = [
  "spam",
  "nudity",
  "malware",
  "profanity",
  "illegal",
  "impersonation",
  "other",
];

/** What an explanation may have, in characters. The sheet's rule: MDK cuts only the team's. */
export const explanationLimit = 1000;

/** The text cut to the limit, by characters and not by UTF-16 units, as Swift's `prefix` does. */
export function limitedExplanation(text: string): string {
  const characters = [...text];
  return characters.length > explanationLimit ? characters.slice(0, explanationLimit).join("") : text;
}

/** A 32-byte hex account id in lower case, or null for anything else. */
export function normalizedAccountId(value: string | null | undefined): string | null {
  if (!value) return null;
  const lower = value.toLowerCase();
  return /^[0-9a-f]{64}$/.test(lower) ? lower : null;
}

/** Whether a snapshot replaces what is shown: MDK's revisions only go up. They are text, as they may not fit a number. */
export function isNewerRevision(revision: string, than: string | null): boolean {
  if (than === null) return true;
  try {
    return BigInt(revision) > BigInt(than);
  } catch {
    return false;
  }
}

export interface BlockedRow {
  accountIdHex: string;
  name: string | null;
}

/** How many people the Blocked page lists: each key once, whatever its case. */
export const blockedCount = (users: readonly BlockedUser[]) =>
  new Set(users.map(({ publicKey }) => publicKey.toLowerCase())).size;

/**
 * One row per blocked key, by name, so that the list does not move when MDK publishes the same people in another order. MDK
 * can list a key twice (a private and a public entry).
 */
export function blockedRows(users: readonly BlockedUser[], nameOf: (accountIdHex: string) => string | null): BlockedRow[] {
  const seen = new Set<string>();
  const rows: BlockedRow[] = [];
  for (const { publicKey } of users) {
    const accountIdHex = publicKey.toLowerCase();
    if (seen.has(accountIdHex)) continue;
    seen.add(accountIdHex);
    rows.push({ accountIdHex, name: nameOf(accountIdHex) });
  }
  const collator = new Intl.Collator(undefined, { sensitivity: "accent" });
  // Somebody without a name is sorted by the key that stands for the name.
  return rows.sort(
    (a, b) =>
      collator.compare(a.name ?? a.accountIdHex, b.name ?? b.accountIdHex) ||
      (a.accountIdHex < b.accountIdHex ? -1 : a.accountIdHex > b.accountIdHex ? 1 : 0),
  );
}

/** Blocking is for anybody but the account that would block: that would hide its own messages. */
export function canBlock(target: string | null | undefined, own: string | null | undefined): boolean {
  const person = target?.toLowerCase();
  const self = own?.toLowerCase();
  return !!person && !!self && person !== self;
}

/** What the block control of a screen about one person shows. */
export type BlockAction =
  /** There, but not usable: the list has not come, or a change that was not confirmed holds it. Never absent. */
  | { type: "inert"; blocked: boolean }
  | { type: "ready"; blocked: boolean }
  /** A change is being published: the row says which. */
  | { type: "publishing"; blocking: boolean };

export function blockAction(is: {
  loaded: boolean;
  /** Which way a change for this person goes, or null when none is under way. */
  publishing: boolean | null;
  uncertain: boolean;
  blocked: boolean;
  target: string | null;
}): BlockAction {
  if (is.publishing !== null) return { type: "publishing", blocking: is.publishing };
  if (!is.target || !is.loaded || is.uncertain) return { type: "inert", blocked: is.blocked };
  return { type: "ready", blocked: is.blocked };
}

/** What happens to "Block and Report"'s report after the block was tried. */
export function blockReportFollowUp(is: { confirmed: boolean; retryPending: boolean; sameAccount: boolean }) {
  if (!is.sameAccount) return "drop";
  if (is.confirmed) return "send";
  return is.retryPending ? "wait" : "drop";
}

/** Somebody else's live message with a valid author key, or null: own messages and deleted ones have nothing to report. */
export function otherAuthor(
  row: Pick<TimelineMessageRecord, "direction" | "sender" | "deleted">,
  own: string | null,
): string | null {
  if (row.deleted || row.direction === "sent") return null;
  const author = normalizedAccountId(row.sender);
  return author === null || author === normalizedAccountId(own) ? null : author;
}

export interface Eligibility {
  /** Shared with the group: never in a chat of two, where it would reach only the person reported. */
  toGroup: boolean;
  /** Privately to the team: only when there is one. */
  toTeam: boolean;
  canBlock: boolean;
  author: string | null;
}

/** Which report and block actions a message's menu offers. Blocking needs no team; only "Block and Report" does. */
export function eligibility(
  row: Pick<TimelineMessageRecord, "direction" | "sender" | "deleted" | "messageIdHex">,
  is: { own: string | null; group: boolean; bubble: boolean; teamAvailable: boolean; canBlock: (author: string) => boolean },
): Eligibility {
  const author = is.bubble ? otherAuthor(row, is.own) : null;
  // A message that is still being sent has no id the group knows.
  const sent = /^[0-9a-f]{64}$/.test(row.messageIdHex);
  return {
    toGroup: author !== null && sent && is.group,
    toTeam: author !== null && is.teamAvailable,
    canBlock: author !== null && is.canBlock(author),
    author,
  };
}

export interface SubmissionPlan {
  toGroup: boolean;
  toTeam: boolean;
}

/**
 * Where one submit goes. Once the group has the report, a retry finishes only what the first submit set out to do, and never
 * reports to the group twice.
 */
export function submissionPlan(is: {
  toGroup: boolean;
  toTeam: boolean;
  groupDone: boolean;
  committedToTeam: boolean | null;
}): SubmissionPlan | null {
  if (is.groupDone) return is.committedToTeam === true ? { toGroup: false, toTeam: true } : null;
  if (!is.toGroup && !is.toTeam) return null;
  return { toGroup: is.toGroup, toTeam: is.toTeam };
}

/** A report kept to be sent later is on its way, never "sent". */
export const groupOutcome = (disposition: SendAcceptDisposition, t: Translate) => t(`safety.group-${disposition}`);
export const teamOutcome = (disposition: SendAcceptDisposition, t: Translate) => t(`safety.team-${disposition}`);

export function outcomeText(group: string | null, team: SendAcceptDisposition | null, t: Translate): string | undefined {
  const parts = [group, team && teamOutcome(team, t)].filter((part): part is string => !!part);
  return parts.length === 0 ? undefined : parts.join(" ");
}

/** The group's report went; the copy to the team did not. Says both, so that a retry claims no more than happened. */
export function teamFailure(group: string | null, failure: string, t: Translate): string {
  return group === null ? failure : `${group} ${t("safety.team-copy-failed")}`;
}

export const historyMessage = (cause: HistoryNoticeCause, t: Translate) => t(`safety.history-${cause}`);

/**
 * What a group's notice is about (HistoryNoticePresentation.groupMessage): the first of its notices the account's list
 * has. One the list does not have still comes from an epoch gap.
 */
export const groupNoticeCause = (noticeIds: readonly string[], notices: readonly HistoryNotice[]): HistoryNoticeCause =>
  notices.find(({ noticeId }) => noticeIds.includes(noticeId))?.cause ?? "epochGap";

/** Only active admins review a group's reports. */
export const canReviewReports = ({
  isSelfAdmin,
  participation,
}: Pick<ConversationHeader["capabilities"], "isSelfAdmin" | "participation">) =>
  isSelfAdmin && participation === "active";

/** The notices about the account as a whole: those of a group are the group's. */
export const accountNotices = (notices: readonly HistoryNotice[]) => notices.filter(({ groupIdHex }) => groupIdHex === null);
