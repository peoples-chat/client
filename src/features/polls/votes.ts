// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Conversation/PollVotesViewModel.swift
// Who voted for what in one poll, a page at a time. Reads never overlap: a refresh that is asked for meanwhile comes after.
import type { PollProjection, PollVote, PollVotePage } from "../../backend/backend";

export const pageSize = 50;
/** A refresh reads no more pages than this, however many there were. */
export const maxRefreshPages = 20;

export interface Cursor {
  votedAt: number;
  voterAccountIdHex: string;
}

export type LoadPage = (after: Cursor | null, limit: number) => Promise<PollVotePage>;

export interface VotesState {
  /** Null once the poll is deleted, or is none any more. */
  poll: PollProjection | null;
  votes: readonly PollVote[];
  hasMoreAfter: boolean;
  loading: boolean;
  /** The last read failed. What was read before stays. */
  failed: boolean;
  /** A first page came: no votes means that there are none. */
  hasLoaded: boolean;
}

type Operation = { type: "first" } | { type: "next"; after: Cursor } | { type: "refresh" };

interface Read {
  votes: PollVote[];
  hasMoreAfter: boolean;
  cursor: Cursor | null;
}

/** One page, or as many as it takes to have `target` votes. */
async function read(loadPage: LoadPage, limit: number, after: Cursor | null, target: number, isCurrent: () => boolean): Promise<Read> {
  const votes = new Map<string, PollVote>();
  let cursor = after;
  let hasMoreAfter = false;
  for (let page = 0; page < maxRefreshPages; page += 1) {
    const { votes: next, hasMoreAfter: more } = await loadPage(cursor, limit);
    for (const vote of next) if (!votes.has(vote.voterAccountIdHex)) votes.set(vote.voterAccountIdHex, vote);
    const last = next.at(-1);
    if (last) cursor = { votedAt: last.votedAt, voterAccountIdHex: last.voterAccountIdHex };
    // After an empty page the next one would be the same.
    hasMoreAfter = more && next.length > 0;
    if (!hasMoreAfter || votes.size >= target || !isCurrent()) break;
  }
  return { votes: [...votes.values()], hasMoreAfter, cursor };
}

export function createPollVotes(loadPage: LoadPage, poll: PollProjection | null, requestedLimit = pageSize) {
  // MDK takes 1 to 100.
  const limit = Math.min(100, Math.max(1, requestedLimit));
  let state: VotesState = { poll, votes: [], hasMoreAfter: false, loading: false, failed: false, hasLoaded: false };
  const listeners = new Set<() => void>();
  let cursor: Cursor | null = null;
  /** The read under way. What one that is not it answers is dropped. */
  let running: object | null = null;
  let refreshRequested = false;
  let failedOperation: Operation | null = null;

  function set(change: Partial<VotesState>) {
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener();
  }

  async function run(operation: Operation): Promise<void> {
    const mine = {};
    running = mine;
    const target = operation.type === "refresh" ? Math.max(state.votes.length, limit) : 1;
    const after = operation.type === "next" ? operation.after : null;
    set({ loading: true });
    let answer: Read | null = null;
    try {
      answer = await read(loadPage, limit, after, target, () => running === mine);
    } catch {
      // Shown as `failed`.
    }
    if (running !== mine) return;
    running = null;
    if (!answer) {
      failedOperation = operation;
      set({ loading: false, failed: true });
    } else {
      failedOperation = null;
      if (operation.type !== "next" || answer.cursor) cursor = answer.cursor;
      const known = new Set(state.votes.map(({ voterAccountIdHex }) => voterAccountIdHex));
      const votes =
        operation.type === "next"
          ? [...state.votes, ...answer.votes.filter(({ voterAccountIdHex }) => !known.has(voterAccountIdHex))]
          : answer.votes;
      set({ votes, hasMoreAfter: answer.hasMoreAfter, loading: false, failed: false, hasLoaded: true });
    }
    if (refreshRequested) {
      refreshRequested = false;
      await refresh();
    }
  }

  /** From the start, without what there was. */
  function reload() {
    running = null;
    refreshRequested = false;
    cursor = null;
    set({ votes: [], hasMoreAfter: false, failed: false });
    return run({ type: "first" });
  }

  /** The same votes again. They stay until the new ones are there. */
  async function refresh(): Promise<void> {
    if (running) refreshRequested = true;
    else if (state.hasLoaded) await run({ type: "refresh" });
    else await reload();
  }

  return {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reload,
    refresh,
    async loadMore() {
      if (!running && state.hasMoreAfter && cursor) await run({ type: "next", after: cursor });
    },
    /** What failed, again. */
    async retry() {
      if (!running && failedOperation) await run(failedOperation);
    },
    /** MDK's row of the poll changed: so may who voted for what. */
    async reproject(changed: PollProjection | null) {
      if (changed === null) {
        running = null;
        refreshRequested = false;
        set({ poll: null, votes: [], hasMoreAfter: false, loading: false, failed: false });
        return;
      }
      set({ poll: changed });
      await refresh();
    },
    cancel() {
      running = null;
      refreshRequested = false;
      set({ loading: false });
    },
  };
}

export type PollVotes = ReturnType<typeof createPollVotes>;

export interface VoteGroup {
  option: PollProjection["options"][number];
  /** In MDK's order. */
  voters: { accountIdHex: string; votedAt: number; blocked: boolean }[];
}

/** Every option, also those nobody chose. Who chose several is under each. Blocked people stay: the tally counts them. */
export function voteGroups({ poll, votes }: Pick<VotesState, "poll" | "votes">, blocked: ReadonlySet<string>): VoteGroup[] {
  return (poll?.options ?? []).map((option) => ({
    option,
    voters: votes
      .filter(({ optionIds }) => optionIds.includes(option.id))
      .map(({ voterAccountIdHex, votedAt }) => ({
        accountIdHex: voterAccountIdHex,
        votedAt,
        blocked: blocked.has(voterAccountIdHex.toLowerCase()),
      })),
  }));
}
