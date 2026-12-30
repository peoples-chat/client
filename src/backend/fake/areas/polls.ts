// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of MDK v0.19.0: crates/traits/src/polls.rs and crates/marmot-app/src/messages/intents.rs.
import { plainMessageBody } from "../../../features/conversation/messages/plainBody";
import type { PollType, PollVotePage, SendSummary } from "../../backend";
import { isLeft } from "../chats";
import { type FakeArea, type FakeContext, ok } from "../context";
import { badTags, bytes, parsedId, refused, runtimeError, scopedCommands, summaryOf } from "../scoped";

const MOST_TAGS = 32;
const MONTH = 30 * 24 * 60 * 60;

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
      endsAt: number | null,
      messageTags: string[][],
    ) {
      return inChat<SendSummary>(scopeId, groupIdHex, true, (accountIdHex, group, known) => {
        if (!known) return runtimeError("not found");
        if (isLeft(known.row)) return refused({ code: "GroupRemoved", groupIdHex: group });
        const now = Math.floor(Date.now() / 1000);
        const bad = badTags(messageTags);
        if (bad) return refused(bad.error);
        if (messageTags.some(([name]) => ["option", "polltype", "endsAt", "response"].includes(name ?? ""))) {
          return runtimeError("poll context cannot override poll fields");
        }
        if (question.trim() === "" || bytes(question) > 1024) return runtimeError("invalid question");
        if (options.length < 2 || options.length > 10) return runtimeError("invalid option count");
        if (options.some((label) => label.trim() === "" || bytes(label) > 256)) return runtimeError("invalid option label");
        if (endsAt !== null && (endsAt <= now || endsAt > now + MONTH)) return runtimeError("invalid deadline");
        const own = options.length + 1 + (endsAt === null ? 0 : 1);
        if (own + messageTags.length > MOST_TAGS) return runtimeError("poll tags exceed limits");
        const replyTo = messageTags.find(([name]) => name === "e")?.[1] ?? null;
        const id = conversations.addOwn(accountIdHex, group, { text: question, tags: [], clientToken: null, replyTo });
        conversations.changeMessage(accountIdHex, group, id, {
          timeline: {
            kind: 1068,
            body: plainMessageBody(""),
            poll: {
              question,
              options: options.map((label, index) => ({ id: String(index), label, votes: 0 })),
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
