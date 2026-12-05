// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-macTests/PollTests.swift (the view model)
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Commands, CommandError } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { createFakeBackend, fail, fakePeople } from "../../backend/fake";
import { seedChats } from "../../backend/fake/chats";
import { toasts } from "../../ui";
import { createConversationWindow } from "../conversation/timeline/conversationWindow";
import { fakePoll, pollEvent } from "./fixtures";
import { createPollModel } from "./model";
import type { PollSubmission } from "./rules";

const self = fakePeople[0]?.accountIdHex ?? "";
const other = fakePeople[1]?.accountIdHex ?? "";
const pass = () => vi.advanceTimersByTimeAsync(0);
const busy: CommandError = { code: "AccountWorkerBusy" };

beforeEach(() => void vi.useFakeTimers({ now: new Date("2026-03-02T09:30:00Z") }));
afterEach(() => {
  toasts.dismiss();
  vi.useRealTimers();
});

async function open({ poll = fakePoll(), overrides = {} as Partial<Commands>, sender = other } = {}) {
  const backend = createFakeBackend(overrides);
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
  const groupIdHex = seedChats(self).find(({ row }) => row.title === "Book club")?.row.groupIdHex ?? "";
  const id = backend.receiveEvent(groupIdHex, pollEvent(poll, sender));
  const conversation = createConversationWindow({ backend, scopeId, groupIdHex });
  conversation.start();
  const place = { canSend: true };
  const messages = () => conversation.state().window?.messages ?? [];
  const model = createPollModel({ backend, scopeId, groupIdHex, ownAccountIdHex: self, messages, canSend: () => place.canSend });
  conversation.subscribe(() => model.observe(messages()));
  await pass();
  const shown = () => messages().find(({ timeline }) => timeline.messageIdHex === id)?.timeline.poll;
  const cast = () => backend.calls("castPollVote").map((call) => call[3]);
  return { backend, scopeId, groupIdHex, id, model, place, shown, cast, pending: () => model.pending().get(id) };
}

/** Votes that answer when the test says so. */
function heldVotes() {
  const answers: ((failure?: CommandError) => void)[] = [];
  const castPollVote: Commands["castPollVote"] = () =>
    new Promise((resolve) => {
      answers.push((failure) => resolve(failure ? fail(failure) : { status: "ok", data: { published: 0, messageIds: [], acceptDisposition: "accepted" } as never }));
    });
  return { answers, overrides: { castPollVote } };
}

describe("a vote", () => {
  it("shows before MDK counts it, until MDK does", async () => {
    const { backend, model, id, pending, shown, cast } = await open({ poll: fakePoll({ pollType: "multipleChoice" }) });
    const gate = backend.hold("castPollVote");
    const voted = model.vote(id, "1");
    expect(pending()).toEqual(["1"]);
    expect(shown()?.localSelection).toEqual([]);
    gate.release();
    await voted;
    await pass();
    expect(cast()).toEqual([["1"]]);
    expect(shown()?.localSelection).toEqual(["1"]);
    expect(pending()).toBeUndefined();
  });

  it("builds on the one under way", async () => {
    const { overrides } = heldVotes();
    const { model, id, cast } = await open({ poll: fakePoll({ pollType: "multipleChoice" }), overrides });
    void model.vote(id, "0");
    void model.vote(id, "2");
    expect(cast()).toEqual([["0"], ["0", "2"]]);
  });

  it("leaves nothing when all fail", async () => {
    const { answers, overrides } = heldVotes();
    const { model, id, pending } = await open({ overrides });
    const older = model.vote(id, "0");
    const newer = model.vote(id, "1");
    await pass();
    answers[0]?.(busy);
    await older;
    expect(pending()).toEqual(["1"]);
    answers[1]?.(busy);
    await newer;
    expect(pending()).toBeUndefined();
  });

  it("that fails leaves the one before, which may still be counted", async () => {
    const { answers, overrides } = heldVotes();
    const { model, id, pending } = await open({ overrides });
    const older = model.vote(id, "0");
    const newer = model.vote(id, "1");
    await pass();
    answers[1]?.(busy);
    await newer;
    expect(pending()).toEqual(["0"]);
    answers[0]?.();
    await older;
    expect(pending()).toEqual(["0"]);
  });

  it("back to what is counted ends, though no row says so", async () => {
    const { answers, overrides } = heldVotes();
    const { model, id, pending } = await open({ poll: fakePoll({ localSelection: ["0"], participants: 1 }), overrides });
    const away = model.vote(id, "1");
    const back = model.vote(id, "0");
    await pass();
    answers[0]?.(busy);
    await away;
    expect(pending()).toEqual(["0"]);
    answers[1]?.();
    await back;
    expect(pending()).toBeUndefined();
  });

  it("that fails is said", async () => {
    const { backend, model, id, pending } = await open({ poll: fakePoll({ localSelection: ["0"], participants: 1 }) });
    backend.fail("castPollVote", busy);
    await model.vote(id, "1");
    expect(pending()).toBeUndefined();
    expect(toasts.active()).toMatchObject({ style: "error", title: "Vote failed", diagnostic: "AccountWorkerBusy" });
  });

  it("is not said to fail to a user who left the account", async () => {
    const { backend, model, id } = await open();
    await unwrap(backend.commands.deactivateAccountScope());
    await model.vote(id, "1");
    expect(toasts.active()).toBeNull();
  });

  it("is not taken by a closed poll, a poll the group does not have, or where nothing can be written", async () => {
    const now = Date.now() / 1000;
    for (const poll of [fakePoll({ open: false }), fakePoll({ endsAt: now - 1 })]) {
      const closed = await open({ poll });
      await closed.model.vote(closed.id, "0");
      expect(closed.cast()).toEqual([]);
    }
    const left = await open();
    left.place.canSend = false;
    await left.model.vote(left.id, "0");
    await left.model.vote("00", "0");
    expect(left.cast()).toEqual([]);
  });

  it("for what is chosen already sends nothing", async () => {
    const { model, id, cast } = await open({ poll: fakePoll({ localSelection: ["0"], participants: 1 }) });
    await model.vote(id, "0");
    expect(cast()).toEqual([]);
  });
});

describe("asking", () => {
  const submission: PollSubmission = { question: "Lunch?", options: ["Tacos", "Ramen"], pollType: "multipleChoice", endsAt: 1_800_000_000 };

  it("sends the poll to this conversation", async () => {
    const { backend, model, scopeId, groupIdHex } = await open();
    await model.create({ ...submission, endsAt: null }, null);
    expect(backend.calls("createPoll")).toEqual([[scopeId, groupIdHex, "Lunch?", ["Tacos", "Ramen"], "multipleChoice", null, []]]);
  });

  it("answers the message it was asked under", async () => {
    const { backend, model, id } = await open();
    await model.create({ ...submission, endsAt: null }, id);
    expect(backend.calls("createPoll")[0]?.[6]).toEqual([["e", id], ["q", id]]);
  });

  it("throws what MDK answers, and where nothing can be written", async () => {
    const { backend, model, place } = await open();
    backend.fail("createPoll", busy);
    await expect(model.create(submission, null)).rejects.toThrow("AccountWorkerBusy");
    place.canSend = false;
    await expect(model.create(submission, null)).rejects.toThrow();
    expect(backend.calls("createPoll")).toHaveLength(1);
  });
});
