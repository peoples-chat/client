// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise, in whitenoise-mac/whitenoise-mac/: Features/Conversation/ConversationViewModel.swift (createPoll,
// votePoll, discardFailedPollVote, clearProjectedPollSelections) and Core/MessageReplyTags.swift
// Asking and voting in an open conversation.
import type { Backend, ConversationMessage, TimelineMessageRecord } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { presentError, t } from "../../i18n";
import { toasts } from "../../ui";
import { isScopeClosed } from "../conversation/composer/model";
import { isOpen, type PollSubmission, reached, sameSelection, toggledSelection } from "./rules";

/** What the account chose and MDK does not show yet, by the poll's message. */
export type PendingSelections = ReadonlyMap<string, readonly string[]>;

export interface PollPlace {
  backend: Backend;
  scopeId: string;
  groupIdHex: string;
  ownAccountIdHex: string;
  /** MDK's messages as they are now. */
  messages: () => readonly ConversationMessage[];
  canSend: () => boolean;
}

interface Attempt {
  selection: readonly string[];
}

export function createPollModel({ backend, scopeId, groupIdHex, ownAccountIdHex, messages, canSend }: PollPlace) {
  const { commands } = backend;
  let pending: PendingSelections = new Map();
  const listeners = new Set<() => void>();
  /** The votes that did not fail and are not shown by MDK yet, the oldest first. */
  const attempts = new Map<string, Attempt[]>();

  function setPending(id: string, selection: readonly string[] | null) {
    const next = new Map(pending);
    if (selection) next.set(id, selection);
    else next.delete(id);
    pending = next;
    for (const listener of [...listeners]) listener();
  }

  const rowOf = (id: string) => messages().find(({ timeline }) => timeline.messageIdHex === id)?.timeline;

  /** The newest vote is the one that is shown. When it fails, that is the newest of the others. */
  function forget(id: string, attempt: Attempt) {
    const all = attempts.get(id);
    if (!all?.includes(attempt)) return;
    const left = all.filter((other) => other !== attempt);
    if (left.length > 0) attempts.set(id, left);
    else attempts.delete(id);
    if (all.at(-1) === attempt) setPending(id, left.at(-1)?.selection ?? null);
  }

  function settle({ messageIdHex: id, poll }: TimelineMessageRecord) {
    const selection = pending.get(id);
    if (!selection || !poll || !sameSelection(poll.localSelection, selection)) return;
    attempts.delete(id);
    setPending(id, null);
  }

  const canVote = (row: TimelineMessageRecord) =>
    canSend() && reached(row, ownAccountIdHex) && row.poll !== null && isOpen(row.poll, Date.now());

  return {
    pending: () => pending,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** MDK's rows: a vote they show is on its way no more. */
    observe(rows: readonly ConversationMessage[]) {
      if (pending.size > 0) for (const { timeline } of rows) settle(timeline);
    },

    /** Chooses an option or takes it out, and sends all that is chosen then. */
    async vote(id: string, optionId: string): Promise<void> {
      const row = rowOf(id);
      if (!row?.poll || !canVote(row)) return;
      const selection = toggledSelection(pending.get(id) ?? row.poll.localSelection, optionId, row.poll);
      if (!selection) return;
      const attempt: Attempt = { selection };
      attempts.set(id, [...(attempts.get(id) ?? []), attempt]);
      setPending(id, selection);
      try {
        await unwrap(commands.castPollVote(scopeId, groupIdHex, id, selection));
        // Back to what MDK shows already, as after a vote that failed: no row comes to say so.
        const now = rowOf(id);
        if (now && attempts.get(id)?.at(-1) === attempt) settle(now);
      } catch (error) {
        forget(id, attempt);
        if (!isScopeClosed(error)) toasts.error(presentError(t("polls.vote-failed"), error));
      }
    },

    /** Asks the group, as an answer to `replyTo` if there is one. Throws when it was not sent. */
    async create({ question, options, pollType, endsAt }: PollSubmission, replyTo: string | null): Promise<void> {
      if (!canSend()) throw new Error("the conversation takes no messages");
      const tags = replyTo === null ? [] : [["e", replyTo], ["q", replyTo]];
      await unwrap(commands.createPoll(scopeId, groupIdHex, question, options, pollType, endsAt, tags));
    },
  };
}

export type PollModel = ReturnType<typeof createPollModel>;
