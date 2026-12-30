// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of MDK v0.19.0: crates/traits/src/polls.rs and crates/marmot-app/src/messages/intents.rs.
import { plainMessageBody } from "../../../features/conversation/messages/plainBody";
import type { PollType, PollVotePage, SendSummary } from "../../backend";
import { isLeft } from "../chats";
import { type FakeArea, type FakeContext, ok } from "../context";
import { checked } from "../pollDraft";
import { parsedId, refused, runtimeError, scopedCommands, summaryOf } from "../scoped";

const MONTH = 30 * 24 * 60 * 60;

/** What a send answers: nothing, or a message by its id (`reply_tags` in api/messages.rs). */
export function replyOf(replyTo: string | null) {
  return replyTo === null || replyTo.trim() === "" ? null : parsedId(replyTo);
}

export const polls = ((context: FakeContext) => {
  const { conversations } = context;
  const { inChat } = scopedCommands(context);

  return {
    async createPoll(
      scopeId: string,
      groupIdHex: string,
      question: string,
      options: string[],
      pollType: PollType,
      lastsSeconds: number | null,
      replyTo: string | null,
    ) {
      const reply = replyOf(replyTo);
      if (reply !== null && typeof reply !== "string") return refused(reply);
      const poll = checked(question, options);
      if (typeof poll === "string") return refused({ code: "PollRefused", issue: poll });
      return inChat<SendSummary>(scopeId, groupIdHex, true, (accountIdHex, group, known) => {
        if (!known) return runtimeError("not found");
        if (isLeft(known.row)) return refused({ code: "GroupRemoved", groupIdHex: group });
        if (lastsSeconds !== null && (lastsSeconds <= 0 || lastsSeconds > MONTH)) return runtimeError("invalid deadline");
        const endsAt = lastsSeconds === null ? null : Math.floor(Date.now() / 1000) + lastsSeconds;
        const { question: asked, options: labels } = poll;
        const id = conversations.addOwn(accountIdHex, group, { text: asked, tags: [], clientToken: null, replyTo: reply });
        conversations.changeMessage(accountIdHex, group, id, {
          timeline: {
            kind: 1068,
            body: plainMessageBody(""),
            poll: {
              question: asked,
              options: labels.map((label, index) => ({ id: String(index), label, votes: 0 })),
              pollType,
              participants: 0,
              localSelection: [],
              creator: accountIdHex,
              endsAt,
              open: true,
            },
          },
        });
        conversations.publish(accountIdHex, group, id);
        return ok(summaryOf(id));
      });
    },

    async castPollVote(scopeId: string, groupIdHex: string, pollEventIdHex: string, optionIds: string[]) {
      const id = parsedId(pollEventIdHex);
      if (typeof id !== "string") return refused(id);
      return inChat<SendSummary>(scopeId, groupIdHex, true, (accountIdHex, group) => {
        const wrong = conversations.castVote(accountIdHex, group, id, accountIdHex, optionIds);
        return wrong === undefined ? ok(summaryOf(conversations.newId(group))) : runtimeError(wrong);
      });
    },

    async pollVotes(
      scopeId: string,
      groupIdHex: string,
      pollEventIdHex: string,
      afterVotedAt: number | null,
      afterVoterAccountIdHex: string | null,
      limit: number,
    ) {
      const id = parsedId(pollEventIdHex);
      if (typeof id !== "string") return refused(id);
      if ((afterVotedAt === null) !== (afterVoterAccountIdHex === null)) {
        return runtimeError("poll vote cursor requires timestamp and voter");
      }
      return inChat<PollVotePage>(scopeId, groupIdHex, false, (accountIdHex) => {
        if (limit < 1 || limit > 100) return runtimeError("poll vote limit must be 1..=100");
        const rest = conversations.votesOf(accountIdHex, id).filter(
          ({ votedAt, voterAccountIdHex }) =>
            afterVotedAt === null ||
            votedAt > afterVotedAt ||
            (votedAt === afterVotedAt && voterAccountIdHex > (afterVoterAccountIdHex ?? "")),
        );
        return ok({ votes: rest.slice(0, limit), hasMoreAfter: rest.length > limit });
      });
    },
  };
}) satisfies FakeArea;
