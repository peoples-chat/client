// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise, in whitenoise-mac/whitenoise-mac/: Features/Conversation/ConversationViewModel.swift (createPoll,
// votePoll) and Core/MessageReplyTags.swift
// Asking and voting in an open conversation. What a press on an option votes for, and the vote on its way, are the core's
// (`voteInPoll`, core/crates/domain/src/conversation/polls/choice.rs and mutations/pending.rs): the window's row shows it as
// `pendingSelection`.
import type { Backend } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { presentError, t } from "../../i18n";
import { toasts } from "../../ui";
import { isScopeClosed } from "../conversation/composer/model";
import type { PollSubmission } from "./rules";

export interface PollPlace {
  backend: Backend;
  scopeId: string;
  groupIdHex: string;
  canSend: () => boolean;
}

export function createPollModel({ backend, scopeId, groupIdHex, canSend }: PollPlace) {
  const { commands } = backend;
  return {
    /** A press on an option: the core votes for it, or takes it in or out of the vote. */
    async vote(id: string, optionId: string): Promise<void> {
      if (!canSend()) return;
      try {
        await unwrap(commands.voteInPoll(scopeId, groupIdHex, id, optionId));
      } catch (error) {
        if (!isScopeClosed(error)) toasts.error(presentError(t("polls.vote-failed"), error));
      }
    },

    /** Asks the group, as an answer to `replyTo` if there is one. Throws when it was not sent. */
    async create({ question, options, pollType, lastsSeconds }: PollSubmission, replyTo: string | null): Promise<void> {
      if (!canSend()) throw new Error("the conversation takes no messages");
      await unwrap(commands.createPoll(scopeId, groupIdHex, question, options, pollType, lastsSeconds, replyTo));
    },
  };
}

export type PollModel = ReturnType<typeof createPollModel>;
