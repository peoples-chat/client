// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-macTests/PollTests.swift (the view model)
// What a press votes for, and the vote on its way, are the core's; here, the fake's as the core has them.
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
  const model = createPollModel({ backend, scopeId, groupIdHex, canSend: () => place.canSend });
  await pass();
  const shown = () => conversation.state().window?.messages.find(({ timeline }) => timeline.messageIdHex === id)?.timeline.poll;
  const cast = () => backend.calls("castPollVote").map((call) => call[3]);
  /** The vote on its way, as the window shows it. */
  const pending = async () => {
    await pass();
    return shown()?.pendingSelection ?? null;
  };
  return { backend, scopeId, groupIdHex, id, model, place, shown, cast, pending };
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
    expect(await pending()).toEqual(["1"]);
    expect(shown()?.localSelection).toEqual([]);
    gate.release();
    await voted;
    expect(cast()).toEqual([["1"]]);
    expect(await pending()).toBeNull();
    expect(shown()?.localSelection).toEqual(["1"]);
  });

  it("builds on the one under way", async () => {
    const { overrides } = heldVotes();
    const { model, id, cast } = await open({ poll: fakePoll({ pollType: "multipleChoice" }), overrides });
    void model.vote(id, "0");
    void model.vote(id, "2");
    await pass();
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
    expect(await pending()).toEqual(["1"]);
    answers[1]?.(busy);
    await newer;
    expect(await pending()).toBeNull();
  });

  it("that fails leaves the one before, which may still be counted", async () => {
    const { answers, overrides } = heldVotes();
    const { model, id, pending } = await open({ overrides });
    const older = model.vote(id, "0");
    const newer = model.vote(id, "1");
    await pass();
    answers[1]?.(busy);
    await newer;
    expect(await pending()).toEqual(["0"]);
    answers[0]?.();
    await older;
    expect(await pending()).toEqual(["0"]);
  });

  it("back to what is counted shows what is counted", async () => {
    const { answers, overrides } = heldVotes();
    const { model, id, pending, cast } = await open({ poll: fakePoll({ localSelection: ["0"], participants: 1 }), overrides });
    const away = model.vote(id, "1");
    expect(await pending()).toEqual(["1"]);
    const back = model.vote(id, "0");
    expect(await pending()).toBeNull();
    answers[0]?.(busy);
    answers[1]?.();
    await Promise.all([away, back]);
    expect(await pending()).toBeNull();
    expect(cast()).toEqual([["1"], ["0"]]);
  });

  it("that fails is said", async () => {
    const { backend, model, id, pending } = await open({ poll: fakePoll({ localSelection: ["0"], participants: 1 }) });
    backend.fail("castPollVote", busy);
    await model.vote(id, "1");
    expect(await pending()).toBeNull();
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
    await left.model.vote("00".repeat(32), "0");
    left.place.canSend = false;
    await left.model.vote(left.id, "0");
    expect(left.cast()).toEqual([]);
    expect(left.backend.calls("voteInPoll")).toHaveLength(1);
  });

  it("for what is chosen already, or for no option of the poll, sends nothing", async () => {
    const { model, id, cast } = await open({ poll: fakePoll({ localSelection: ["0"], participants: 1 }) });
    await model.vote(id, "0");
    await model.vote(id, "9");
    expect(cast()).toEqual([]);
  });
});

describe("asking", () => {
  const submission: PollSubmission = { question: "Lunch?", options: ["Tacos", "Ramen"], pollType: "multipleChoice", lastsSeconds: 3600 };

  it("sends the poll to this conversation", async () => {
    const { backend, model, scopeId, groupIdHex } = await open();
    await model.create({ ...submission, lastsSeconds: null }, null);
    expect(backend.calls("createPoll")).toEqual([[scopeId, groupIdHex, "Lunch?", ["Tacos", "Ramen"], "multipleChoice", null, null]]);
  });

  it("answers the message it was asked under", async () => {
    const { backend, model, id } = await open();
    await model.create(submission, id);
    expect(backend.calls("createPoll")[0]?.slice(5)).toEqual([3600, id]);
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
