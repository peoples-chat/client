// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise, in whitenoise-mac/whitenoise-mac/: Features/Conversation/PollPresentation.swift,
// Views/PollMessageViews.swift (PollOptionVisualState, PollFooter) and Views/ComposerAttachmentMenu.swift (pollsAvailable)
// What a poll shows and takes, without a screen.
import type { PollProjection, PollType, TimelineMessageRecord } from "../../backend/backend";
import type { Translate } from "../../i18n";
import { isLocalRow } from "../conversation/composer/optimistic";
import { deliveryState } from "../conversation/messages/rules";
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
export const reached = (row: TimelineMessageRecord, own: string | null) =>
  !row.deleted && !isLocalRow(row.messageIdHex) && !["sending", "failed"].includes(deliveryState(row, own));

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

// A new poll

export const minOptions = 2;
export const maxOptions = 10;
export const maxQuestionBytes = 1024;
export const maxOptionBytes = 256;

export const durations = { none: null, oneHour: 3600, oneDay: 24 * 3600, oneWeek: 7 * 24 * 3600 } as const;
export type Duration = keyof typeof durations;

export interface PollDraft {
  question: string;
  options: readonly string[];
  multiple: boolean;
  duration: Duration;
}

export const emptyDraft: PollDraft = { question: "", options: ["", ""], multiple: false, duration: "none" };

export type DraftIssue = "missing-question" | "question-too-long" | "too-few-options" | "option-too-long" | "duplicate-option";

export interface PollSubmission {
  question: string;
  options: string[];
  pollType: PollType;
  endsAt: number | null;
}

export function withOption(draft: PollDraft): PollDraft {
  return draft.options.length < maxOptions ? { ...draft, options: [...draft.options, ""] } : draft;
}

export function withoutOption(draft: PollDraft, index: number): PollDraft {
  if (draft.options.length <= minOptions) return draft;
  return { ...draft, options: draft.options.filter((_, at) => at !== index) };
}

/** As MDK takes text: no controls, nothing that turns the text around, no space around it. Line breaks become spaces. */
export function normalized(value: string): string {
  return value
    .replace(/[\n-\r\u{85}\u{2028}\u{2029}]/gu, " ")
    .replace(/[\p{Cc}\u{61c}\u{200e}\u{200f}\u{202a}-\u{202e}\u{2066}-\u{2069}]/gu, "")
    .replace(/^\p{Zs}+|\p{Zs}+$/gu, "");
}

const bytes = (text: string) => new TextEncoder().encode(text).length;

/** The same but for capitals and accents. Only the accents of Latin, Greek and Cyrillic: elsewhere marks are vowels. */
const folded = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u{300}-\u{36f}]/gu, "")
    .toLowerCase();

/** What MDK would be asked to send, or what is wrong. Options that are left blank do not count. */
export function validated(draft: PollDraft, nowMs: number): { submission: PollSubmission } | { issue: DraftIssue } {
  const question = normalized(draft.question);
  if (question === "") return { issue: "missing-question" };
  if (bytes(question) > maxQuestionBytes) return { issue: "question-too-long" };
  const options = draft.options.map(normalized).filter((label) => label !== "");
  if (options.length < minOptions) return { issue: "too-few-options" };
  if (options.some((label) => bytes(label) > maxOptionBytes)) return { issue: "option-too-long" };
  if (new Set(options.map(folded)).size < options.length) return { issue: "duplicate-option" };
  const seconds = durations[draft.duration];
  return {
    submission: {
      question,
      options,
      pollType: draft.multiple ? "multipleChoice" : "singleChoice",
      endsAt: seconds === null ? null : Math.max(0, Math.floor(nowMs / 1000)) + seconds,
    },
  };
}
