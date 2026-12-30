// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise, in whitenoise-mac/whitenoise-mac/: Features/Conversation/PollPresentation.swift,
// Views/PollMessageViews.swift (PollOptionVisualState, PollFooter) and Views/ComposerAttachmentMenu.swift (pollsAvailable)
// What a poll shows and takes, without a screen.
import { commandErrorOf, type PollIssue, type PollProjection, type PollType, type TimelineMessageRecord } from "../../backend/backend";
import type { MessageKey, Translate } from "../../i18n";
import { isLocalRow } from "../conversation/composer/optimistic";
import { messageBody } from "../conversation/messages/sanitize";

/** MDK says whether it is open when it reads the row. One on the screen still closes at its deadline. */
export function isOpen({ open, endsAt }: PollProjection, nowMs: number): boolean {
  return open && (endsAt === null || nowMs / 1000 <= endsAt);
}

/** How long until a poll on the screen closes; null when it does not. */
export function closesIn(poll: PollProjection, nowMs: number): number | null {
  return poll.endsAt !== null && isOpen(poll, nowMs) ? Math.max(0, (poll.endsAt + 1) * 1000 - nowMs) : null;
}

/**
 * The selection that pressing an option makes; null when it changes nothing. MDK v0.19.0 takes no empty one, so a vote can be
 * changed and not taken back.
 */
export function toggledSelection(
  current: readonly string[],
  optionId: string,
  { pollType, options }: Pick<PollProjection, "pollType" | "options">,
): string[] | null {
  const order = options.map(({ id }) => id);
  if (!order.includes(optionId)) return null;
  if (pollType === "singleChoice") return current.length === 1 && current[0] === optionId ? null : [optionId];
  const selected = new Set(current);
  if (!selected.delete(optionId)) selected.add(optionId);
  const next = order.filter((id) => selected.has(id));
  return next.length > 0 ? next : null;
}

export const sameSelection = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));

/** The share of the voters who chose an option. */
export const fraction = (votes: number, participants: number) => (participants > 0 ? Math.min(1, votes / participants) : 0);

/** What an option shows: what MDK counted, and whether a vote on its way changes that. */
export function optionState(optionId: string, poll: PollProjection, pending: readonly string[] | null, open: boolean) {
  const selected = poll.localSelection.includes(optionId);
  return { selected, changing: open && pending !== null && pending.includes(optionId) !== selected };
}

/** Whether the row got to the group, so that it can be voted in. */
export const reached = (row: TimelineMessageRecord) =>
  !row.deleted && !isLocalRow(row.messageIdHex) && row.delivery !== "sending" && row.delivery !== "failed";

/** Nobody who voted is nobody to show. */
export const offersVotes = (row: TimelineMessageRecord) => !row.deleted && (row.poll?.participants ?? 0) > 0;

/** Who is still missing, or, before the user voted, what to do. */
function standing(poll: PollProjection, t: Translate, members: number | null, canVote: boolean): string {
  if (canVote && poll.localSelection.length === 0) return t(poll.pollType === "multipleChoice" ? "polls.tap-many" : "polls.tap-one");
  if (members === null) return t("polls.votes", { count: poll.participants });
  // Who voted and left the group is counted too.
  const missing = Math.max(0, members - poll.participants);
  return missing === 0 ? t("polls.everyone") : t("polls.still", { count: missing });
}

export function footerText(
  poll: PollProjection,
  open: boolean,
  locale: string,
  t: Translate,
  { members = null, canVote = false }: { members?: number | null; canVote?: boolean } = {},
): string {
  const votes = open ? standing(poll, t, members, canVote) : t("polls.votes", { count: poll.participants });
  if (!open) return `${votes} · ${t("polls.final-results")}`;
  if (poll.endsAt === null) return votes;
  return `${votes} · ${t("polls.ends-at", { date: dateText(poll.endsAt, locale) })}`;
}

/** A moment, in seconds. */
export const dateText = (seconds: number, locale: string) =>
  new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(seconds * 1000);

/** What others wrote, safe to show. */
export const pollText = (raw: string) => messageBody(raw);

// A new poll. The core checks it when it is sent and says what is wrong (`PollRefused`); `limits` has how many options.

export const durations = { none: null, oneHour: 3600, oneDay: 24 * 3600, oneWeek: 7 * 24 * 3600 } as const;
export type Duration = keyof typeof durations;

export interface PollDraft {
  question: string;
  options: readonly string[];
  multiple: boolean;
  duration: Duration;
}

export const emptyDraft: PollDraft = { question: "", options: ["", ""], multiple: false, duration: "none" };

/** What is sent: the draft as it was written. */
export interface PollSubmission {
  question: string;
  options: string[];
  pollType: PollType;
  lastsSeconds: number | null;
}

export const submissionOf = ({ question, options, multiple, duration }: PollDraft): PollSubmission => ({
  question,
  options: [...options],
  pollType: multiple ? "multipleChoice" : "singleChoice",
  lastsSeconds: durations[duration],
});

/** The words of what the core found wrong, and whether they are about the question or the options. */
export const issueTexts: Record<Exclude<PollIssue, "tooManyOptions">, { key: MessageKey; question: boolean }> = {
  missingQuestion: { key: "polls.missing-question", question: true },
  questionTooLong: { key: "polls.question-too-long", question: true },
  tooFewOptions: { key: "polls.too-few-options", question: false },
  optionTooLong: { key: "polls.option-too-long", question: false },
  duplicateOption: { key: "polls.duplicate-option", question: false },
};

/** What the core refused a poll for; null for any other failure. More options than the most is never written. */
export function refusedFor(error: unknown): Exclude<PollIssue, "tooManyOptions"> | null {
  const failure = commandErrorOf(error);
  return failure?.code === "PollRefused" && failure.issue !== "tooManyOptions" ? failure.issue : null;
}

export function withOption(draft: PollDraft, most: number): PollDraft {
  return draft.options.length < most ? { ...draft, options: [...draft.options, ""] } : draft;
}

export function withoutOption(draft: PollDraft, index: number, fewest: number): PollDraft {
  if (draft.options.length <= fewest) return draft;
  return { ...draft, options: draft.options.filter((_, at) => at !== index) };
}
