// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of MDK v0.19.0: crates/traits/src/polls.rs and crates/marmot-app/src/messages/intents.rs.
import { plainMessageBody } from "../../../features/conversation/messages/plainBody";
import type {
  ChannelId,
  PollProjection,
  PollType,
  PollVote,
  PollVotePage,
  PollVotes,
  SendSummary,
  VoteGroup,
} from "../../backend";
import { isLeft } from "../chats";
import { type FakeArea, type FakeContext, ok } from "../context";
import { checked } from "../pollDraft";
import { parsedId, refused, runtimeError, scopedCommands, summaryOf } from "../scoped";

const MONTH = 30 * 24 * 60 * 60;
/** As the core's `votes::PAGE` and `MAX_REFRESH_PAGES`. */
const PAGE = 50;
const MAX_REFRESH_PAGES = 20;

type Cursor = { votedAt: number; voterAccountIdHex: string };
type Operation = { type: "first" } | { type: "next"; after: Cursor } | { type: "refresh" };
interface Votes {
  votes: PollVote[];
  cursor: Cursor | null;
  hasMoreAfter: boolean;
  hasLoaded: boolean;
}
type Known = { type: "nothing" } | { type: "poll"; poll: PollProjection } | { type: "gone" };

/** As the core's `read_pages`. */
async function readPages(
  page: (after: Cursor | null, limit: number) => Promise<PollVotePage | undefined>,
  after: Cursor | null,
  target: number,
): Promise<Votes | undefined> {
  const read: Votes = { votes: [], cursor: after, hasMoreAfter: false, hasLoaded: true };
  for (let pages = 0; pages < MAX_REFRESH_PAGES; pages += 1) {
    const next = await page(read.cursor, PAGE);
    if (!next) return undefined;
    const last = next.votes.at(-1);
    if (last) read.cursor = { votedAt: last.votedAt, voterAccountIdHex: last.voterAccountIdHex };
    read.hasMoreAfter = next.hasMoreAfter && next.votes.length > 0;
    for (const vote of next.votes) {
      if (!read.votes.some((known) => known.voterAccountIdHex === vote.voterAccountIdHex)) read.votes.push(vote);
    }
    if (!read.hasMoreAfter || read.votes.length >= target) break;
  }
  return read;
}

/** As the core's `Votes::after`. */
function after(was: Votes, operation: Operation, read: Votes): Votes {
  if (operation.type !== "next") return read;
  const votes = [...was.votes];
  for (const vote of read.votes) {
    if (!votes.some((known) => known.voterAccountIdHex === vote.voterAccountIdHex)) votes.push(vote);
  }
  return { votes, cursor: read.cursor ?? was.cursor, hasMoreAfter: read.hasMoreAfter, hasLoaded: true };
}

/** As the core's `shown`. */
function shownOf(known: Known, votes: Votes, blocked: ReadonlySet<string>, loading: boolean, failed: boolean): PollVotes {
  if (known.type === "gone") {
    return { poll: null, gone: true, groups: [], voters: 0, hasMoreAfter: false, loading: false, failed: false, hasLoaded: true };
  }
  const poll = known.type === "poll" ? known.poll : null;
  const groups: VoteGroup[] = (poll?.options ?? []).map((option) => ({
    option,
    voters: votes.votes
      .filter(({ optionIds }) => optionIds.includes(option.id))
      .map(({ voterAccountIdHex, votedAt }) => ({
        accountIdHex: voterAccountIdHex,
        votedAt,
        blocked: blocked.has(voterAccountIdHex.toLowerCase()),
      })),
  }));
  return { poll, gone: false, groups, voters: votes.votes.length, hasMoreAfter: votes.hasMoreAfter, loading, failed, hasLoaded: votes.hasLoaded };
}

/** What a send answers: nothing, or a message by its id (`reply_tags` in api/messages.rs). */
export function replyOf(replyTo: string | null) {
  return replyTo === null || replyTo.trim() === "" ? null : parsedId(replyTo);
}

/** As the core's `choice::toggled`: what a press on an option votes for; null when it changes nothing. */
function toggled(current: readonly string[], optionId: string, { pollType, options }: PollProjection): string[] | null {
  const order = options.map(({ id }) => id);
  if (!order.includes(optionId)) return null;
  if (pollType === "singleChoice") return current.length === 1 && current[0] === optionId ? null : [optionId];
  const selected = new Set(current);
  if (!selected.delete(optionId)) selected.add(optionId);
  const next = order.filter((id) => selected.has(id));
  return next.length > 0 ? next : null;
}

/** As the core's `choice::same`. */
const same = (a: readonly string[] | null, b: readonly string[] | null) =>
  a === null || b === null ? a === b : a.length === b.length && a.every((id) => b.includes(id));

export const polls = ((context: FakeContext) => {
  const { conversations, safety, subscriptions } = context;
  const { inChat } = scopedCommands(context);
  /** The open votes sheets, and what asks each for more. */
  const sheets = new Map<string, () => void>();
  /**
   * The votes on their way by account and poll, the oldest first, as the core's `PendingActions` has them
   * (mutations/pending.rs): the newest is the row's `pendingSelection` until the row counts it.
   */
  const votesOnTheWay = new Map<string, { number: number; selection: string[] }[]>();
  let numbered = 0;

  function showVote(accountIdHex: string, group: string, id: string) {
    const key = `${accountIdHex} ${id}`;
    const poll = conversations.of(accountIdHex, group)?.messages.find(({ timeline }) => timeline.messageIdHex === id)?.timeline.poll;
    if (!poll) return;
    let newest = votesOnTheWay.get(key)?.at(-1)?.selection ?? null;
    if (same(newest, poll.localSelection)) {
      votesOnTheWay.delete(key);
      newest = null;
    }
    if (!same(poll.pendingSelection ?? null, newest)) {
      conversations.changeMessage(accountIdHex, group, id, { timeline: { poll: { ...poll, pendingSelection: newest } } });
    }
  }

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
              pendingSelection: null,
            },
          },
        });
        conversations.publish(accountIdHex, group, id);
        return ok(summaryOf(id));
      });
    },

    async voteInPoll(scopeId: string, groupIdHex: string, pollEventIdHex: string, optionId: string) {
      const id = parsedId(pollEventIdHex);
      if (typeof id !== "string") return refused(id);
      type Begun = { accountIdHex: string; group: string; number: number; selection: string[] } | null;
      const begun = inChat<Begun>(scopeId, groupIdHex, true, (accountIdHex, group, known) => {
        const row = known?.messages.find(({ timeline }) => timeline.messageIdHex === id)?.timeline;
        const poll = row?.poll;
        const over = poll?.endsAt !== null && poll?.endsAt !== undefined && Date.now() / 1000 > poll.endsAt;
        if (!row || row.deleted || !poll || !row.actions.vote || over) return ok(null);
        const key = `${accountIdHex} ${id}`;
        const selection = toggled(votesOnTheWay.get(key)?.at(-1)?.selection ?? poll.localSelection, optionId, poll);
        if (!selection) return ok(null);
        numbered += 1;
        votesOnTheWay.set(key, [...(votesOnTheWay.get(key) ?? []), { number: numbered, selection }]);
        showVote(accountIdHex, group, id);
        return ok({ accountIdHex, group, number: numbered, selection });
      });
      if (begun.status === "error") return begun;
      if (begun.data === null) return ok(null);
      const { accountIdHex, group, number, selection } = begun.data;
      const sent = await context.commands().castPollVote(scopeId, groupIdHex, id, selection);
      // Refused, the newest of the others is shown; taken, the older ones are over.
      const key = `${accountIdHex} ${id}`;
      const left = (votesOnTheWay.get(key) ?? []).filter(({ number: one }) => (sent.status === "error" ? one !== number : one >= number));
      if (left.length > 0) votesOnTheWay.set(key, left);
      else votesOnTheWay.delete(key);
      showVote(accountIdHex, group, id);
      return sent.status === "error" ? sent : ok(null);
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

    /** As the core's `votes::keep`: one read at a time, again whenever the chat changes. */
    async openPollVotes(scopeId: string, groupIdHex: string, pollEventIdHex: string, channel: ChannelId) {
      const group = groupIdHex.trim().toLowerCase();
      if (!/^([0-9a-f]{2}){1,1024}$/.test(group)) return refused({ code: "InvalidHex", details: "invalid hex" });
      const id = parsedId(pollEventIdHex);
      if (typeof id !== "string") return refused(id);
      let shown = shownOf({ type: "nothing" }, { votes: [], cursor: null, hasMoreAfter: false, hasLoaded: false }, new Set(), true, false);
      const opened = subscriptions.openSubscription(scopeId, channel, shown, 1);
      if (opened.status !== "ok") return opened;
      const { subId } = opened.data;
      const isOpen = () => {
        const open = subscriptions.openSubscriptions().some((sheet) => sheet.subId === subId);
        if (!open) sheets.delete(subId);
        return open;
      };
      const show = (next: PollVotes) => {
        if (JSON.stringify(next) === JSON.stringify(shown)) return;
        shown = next;
        subscriptions.sendUpdate(subId, { latest: () => shown });
      };
      let votes: Votes = { votes: [], cursor: null, hasMoreAfter: false, hasLoaded: false };
      let known: Known = { type: "nothing" };
      let blocked: ReadonlySet<string> = new Set();
      let failed: Operation | null = null;
      let running = false;
      let changed = false;
      let asked = 0;

      const page = async (cursor: Cursor | null, limit: number) => {
        const answer = await context
          .commands()
          .pollVotes(scopeId, groupIdHex, pollEventIdHex, cursor?.votedAt ?? null, cursor?.voterAccountIdHex ?? null, limit);
        return answer.status === "ok" ? answer.data : undefined;
      };
      const run = async (operation: Operation) => {
        running = true;
        changed = false;
        show({ ...shown, loading: true });
        const account = subscriptions.accountOf(scopeId);
        if (account === undefined) return;
        const row = conversations.of(account, group)?.messages.find(({ timeline }) => timeline.messageIdHex === id)?.timeline;
        const list = new Set(safety.blocked(account).users.map(({ publicKey }) => publicKey.toLowerCase()));
        failed = null;
        if (!row?.poll || row.deleted) {
          known = { type: "gone" };
          votes = { votes: [], cursor: null, hasMoreAfter: false, hasLoaded: false };
        } else {
          known = { type: "poll", poll: row.poll };
          blocked = list;
          const target =
            operation.type === "refresh" ? Math.max(votes.votes.length, PAGE) : 1;
          const read = await readPages(page, operation.type === "next" ? operation.after : null, target);
          if (!isOpen()) return;
          if (read) votes = after(votes, operation, read);
          else failed = operation;
        }
        show(shownOf(known, votes, blocked, false, failed !== null));
        running = false;
        next();
      };
      const next = () => {
        if (running || !isOpen()) return;
        if (changed) {
          void run(votes.hasLoaded ? { type: "refresh" } : { type: "first" });
          return;
        }
        while (asked > 0) {
          asked -= 1;
          if (failed) return void run(failed);
          if (votes.hasMoreAfter && votes.cursor) return void run({ type: "next", after: votes.cursor });
        }
      };
      sheets.set(subId, () => {
        asked += 1;
        next();
      });
      conversations.onChange((_, chat) => {
        if (chat !== group) return;
        changed = true;
        next();
      });
      void run({ type: "first" });
      return opened;
    },

    async morePollVotes(subId: string) {
      const more = sheets.get(subId);
      if (!more || !subscriptions.openSubscriptions().some((sheet) => sheet.subId === subId)) {
        return runtimeError("the votes are not open");
      }
      more();
      return ok(null);
    },
  };
}) satisfies FakeArea;
