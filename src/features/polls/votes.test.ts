// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-macTests/PollVotesTests.swift
import { describe, expect, it } from "vitest";
import type { PollVote, PollVotePage } from "../../backend/backend";
import { fakePoll } from "./fixtures";
import { createPollVotes, type Cursor, maxRefreshPages, voteGroups } from "./votes";

const [alice, bob, carol] = ["a", "b", "c"].map((letter) => letter.repeat(64)) as [string, string, string];
const vote = (voterAccountIdHex: string, optionIds: string[], votedAt: number): PollVote => ({ voterAccountIdHex, optionIds, votedAt });
const page = (votes: PollVote[], hasMoreAfter = false): PollVotePage => ({ votes, hasMoreAfter });
const voters = (votes: readonly PollVote[]) => votes.map(({ voterAccountIdHex }) => voterAccountIdHex);

const poll = fakePoll({ pollType: "multipleChoice", participants: 3 });

/** Answers in order, the last one again and again. Reads wait while `held`. */
function open(answers: (PollVotePage | "fails")[], limit = 2) {
  const requests: { after: Cursor | null; limit: number }[] = [];
  const waiting: (() => void)[] = [];
  const place = { held: false, answers: [...answers] };
  const votes = createPollVotes(
    async (after, asked) => {
      requests.push({ after, limit: asked });
      const answer = place.answers.length > 1 ? place.answers.shift() : place.answers[0];
      if (place.held) await new Promise<void>((resolve) => waiting.push(resolve));
      if (!answer || answer === "fails") throw new Error("refused");
      return answer;
    },
    poll,
    limit,
  );
  return { votes, requests, place, release: () => waiting.shift()?.() };
}

describe("pages", () => {
  it("follow the last vote, and make the tally together", async () => {
    const { votes, requests } = open([page([vote(alice, ["0"], 100), vote(bob, ["0", "1"], 200)], true), page([vote(carol, ["1"], 300)])]);
    await votes.reload();
    expect(votes.state().hasMoreAfter).toBe(true);
    await votes.loadMore();
    await votes.loadMore();
    expect(requests).toEqual([
      { after: null, limit: 2 },
      { after: { votedAt: 200, voterAccountIdHex: bob }, limit: 2 },
    ]);
    const groups = voteGroups(votes.state(), new Set());
    expect(groups.map(({ option }) => option.id)).toEqual(["0", "1", "2"]);
    expect(groups.map((group) => group.voters.map(({ accountIdHex }) => accountIdHex))).toEqual([[alice, bob], [bob, carol], []]);
  });

  it("are dropped when the list starts again", async () => {
    const { votes, requests, place, release } = open([page([vote(alice, ["0"], 100)], true), page([vote(carol, ["1"], 300)])]);
    place.held = true;
    const stale = votes.reload();
    place.held = false;
    await votes.reload();
    release();
    await stale;
    expect(requests).toHaveLength(2);
    expect(votes.state()).toMatchObject({ hasMoreAfter: false, loading: false });
    expect(voters(votes.state().votes)).toEqual([carol]);
  });

  it("are read one at a time", async () => {
    const { votes, requests, place, release } = open([page([vote(alice, ["0"], 100)], true)]);
    place.held = true;
    const first = votes.reload();
    expect(votes.state().loading).toBe(true);
    await votes.loadMore();
    release();
    await first;
    expect(requests).toHaveLength(1);
  });

  it("end with an empty one, whatever it says", async () => {
    const { votes } = open([page([], true)]);
    await votes.reload();
    expect(votes.state()).toMatchObject({ votes: [], hasMoreAfter: false, failed: false, hasLoaded: true });
  });

  it("have 1 to 100 votes", async () => {
    for (const [asked, limit] of [[0, 1], [-5, 1], [50, 50], [100, 100], [1000, 100]] as const) {
      const { votes, requests } = open([page([])], asked);
      await votes.reload();
      expect(requests[0]?.limit).toBe(limit);
    }
  });

  it("do not name a voter twice", async () => {
    const { votes } = open([page([vote(alice, ["0"], 100)], true), page([vote(alice, ["0"], 100), vote(bob, ["1"], 200)])]);
    await votes.reload();
    await votes.loadMore();
    expect(voters(votes.state().votes)).toEqual([alice, bob]);
  });

  it("keep what there was when one fails, and go on from there", async () => {
    const { votes, requests, place } = open([page([vote(alice, ["0"], 100)], true), "fails"]);
    await votes.reload();
    await votes.loadMore();
    expect(votes.state().failed).toBe(true);
    expect(voters(votes.state().votes)).toEqual([alice]);
    place.answers = [page([vote(bob, ["1"], 200)])];
    await votes.retry();
    expect(votes.state().failed).toBe(false);
    expect(voters(votes.state().votes)).toEqual([alice, bob]);
    expect(requests.at(-1)?.after).toEqual({ votedAt: 100, voterAccountIdHex: alice });
  });
});

describe("a refresh", () => {
  it("keeps the list until it has another one, as long as there was", async () => {
    const { votes, requests, place, release } = open([
      page([vote(alice, ["0"], 100)], true),
      page([vote(bob, ["0"], 200)]),
      page([vote(alice, ["1"], 400)], true),
      page([vote(carol, ["1"], 500)]),
    ], 1);
    await votes.reload();
    await votes.loadMore();
    place.held = true;
    const changed = fakePoll({ participants: 2 });
    const refreshed = votes.reproject(changed);
    expect(voters(votes.state().votes)).toEqual([alice, bob]);
    expect(votes.state().poll).toBe(changed);
    place.held = false;
    release();
    await refreshed;
    expect(voters(votes.state().votes)).toEqual([alice, carol]);
    expect(requests[2]?.after).toBeNull();
    expect(requests).toHaveLength(4);
  });

  it("comes after the read under way", async () => {
    const { votes, requests, place, release } = open([page([vote(alice, ["0"], 100)]), page([vote(alice, ["1"], 400)])]);
    place.held = true;
    const first = votes.reload();
    await votes.refresh();
    await votes.refresh();
    expect(requests).toHaveLength(1);
    place.held = false;
    release();
    await first;
    expect(requests).toHaveLength(2);
    expect(votes.state().votes[0]?.optionIds).toEqual(["1"]);
  });

  it("that fails keeps the list, and is repeated", async () => {
    const { votes, place } = open([page([vote(alice, ["0"], 100)]), "fails"]);
    await votes.reload();
    await votes.refresh();
    expect(votes.state().failed).toBe(true);
    expect(voters(votes.state().votes)).toEqual([alice]);
    place.answers = [page([vote(bob, ["1"], 200)])];
    await votes.retry();
    expect(voters(votes.state().votes)).toEqual([bob]);
  });

  it("reads a bounded number of pages", async () => {
    let next = 0;
    const endless = createPollVotes(async () => page([vote(String((next += 1)), ["0"], next)], true), poll, 1);
    await endless.reload();
    for (let more = 0; more < 30; more += 1) await endless.loadMore();
    next = 0;
    await endless.refresh();
    expect(next).toBe(maxRefreshPages);
  });
});

it("has no votes only once a read said so", async () => {
  const { votes, place, release } = open([page([])]);
  place.held = true;
  const first = votes.reload();
  expect(votes.state()).toMatchObject({ hasLoaded: false, loading: true });
  release();
  await first;
  expect(votes.state()).toMatchObject({ hasLoaded: true, loading: false, votes: [] });
});

it("shows nothing of a poll that is gone, and reads no more when it is closed", async () => {
  const { votes, place, release } = open([page([vote(alice, ["0"], 100)])]);
  await votes.reload();
  await votes.reproject(null);
  expect(votes.state()).toMatchObject({ poll: null, votes: [], loading: false });
  place.held = true;
  const late = votes.reload();
  votes.cancel();
  release();
  await late;
  expect(votes.state()).toMatchObject({ votes: [], loading: false });
});

it("keeps blocked voters and marks them", () => {
  const given = [vote(alice, ["0"], 100), vote(bob.toUpperCase(), ["0"], 200)];
  const [first] = voteGroups({ poll, votes: given }, new Set([bob]));
  expect(first?.voters.map(({ blocked }) => blocked)).toEqual([false, true]);
});
