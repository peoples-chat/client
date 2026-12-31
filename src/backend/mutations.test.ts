// SPDX-License-Identifier: AGPL-3.0-only
// Edits, deletions, reactions, polls and disappearing messages over the fake, and what the real commands send. After the
// rules of MDK v0.19.0's crates/marmot-app/src/messages/intents.rs and client/retention.rs.
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import type {
  Commands,
  ConversationWindowUpdate,
  MessagesExpired,
  OpenCommandResult,
  OpenError,
  PollIssue,
  SendSummary,
} from "./backend";
import { applyConversationUpdate, type ConversationState } from "./conversation";
import { createFakeBackend, fail, fakePeople } from "./fake";
import { createTauriBackend } from "./tauri";

const [alice, bob, carol] = fakePeople;
if (!alice || !bob || !carol) throw new Error("the fake knows nobody");

beforeEach(() => void vi.useFakeTimers({ now: 1_800_000_000_000 }));
afterEach(() => {
  clearMocks();
  vi.useRealTimers();
});

const runtimeError = { status: "error", error: { code: "Runtime" } };
const badHex = { status: "error", error: { code: "InvalidHex" } };
const missing = "00".repeat(32);
const group = (number: number) => number.toString(16).padStart(32, "0");
const ana = group(2);
const bookClub = group(3);
const left = group(8);

async function data<Data>(answer: Promise<OpenCommandResult<Data>>): Promise<Data> {
  const result = await answer;
  if (result.status === "error") throw new Error(result.error.code);
  return result.data;
}

const idOf = ({ messageIds: [id] }: SendSummary) => id ?? "";

/** Alice's account with a window over a chat, and a message of her own in it. */
async function chat(groupIdHex: string) {
  const backend = createFakeBackend();
  const { commands } = backend;
  const { scopeId } = await data(commands.activateAccountScope(alice?.npub ?? ""));
  let state: ConversationState | null = null;
  const show = (update: ConversationWindowUpdate) => {
    state = applyConversationUpdate(state, update);
  };
  const channel = backend.channel<ConversationWindowUpdate>((message) => {
    if (message.type !== "update") return;
    show(message.data);
    // As the front end: the next update comes once this one is answered.
    void commands.ackSubscription(message.subId);
  });
  const opened = await data(commands.openConversationWindow(scopeId, groupIdHex, { type: "latest" }, null, 0, channel));
  show(opened.snapshot);
  await vi.advanceTimersByTimeAsync(0);
  const last = () => {
    if (!state) throw new Error("no state");
    return state;
  };
  const message = (id: string) => last().messages.find(({ timeline }) => timeline.messageIdHex === id);
  const mine = (await data(commands.sendTextWithClientToken(scopeId, groupIdHex, "mine", [], "mine"))).messageIdHex;
  await vi.advanceTimersByTimeAsync(0);
  const theirs = last().messages.find(({ timeline }) => timeline.direction === "received")?.timeline.messageIdHex ?? "";
  return { backend, commands, scopeId, last, message, mine, theirs };
}

describe("an edit", () => {
  it("replaces the text and keeps the versions", async () => {
    const { commands, scopeId, message, mine } = await chat(ana);
    const ids: string[] = [];
    for (const text of ["first", "second", "third"]) {
      ids.push(idOf(await data(commands.editMessage(scopeId, ana.toUpperCase(), mine.toUpperCase(), text))));
    }
    expect(message(mine)?.timeline).toMatchObject({
      plaintext: "third",
      edit: { editCount: 3, latestEditMessageIdHex: ids[2] },
    });
    const page = await data(commands.messageEditHistory(scopeId, ana, mine, null, null, 2));
    expect(page.versions.map(({ plaintext }) => plaintext)).toEqual(["second", "third"]);
    expect(page.hasMoreBefore).toBe(true);
    const [oldest] = page.versions;
    if (!oldest) throw new Error("no version");
    const older = await data(
      commands.messageEditHistory(scopeId, ana, mine, oldest.editedAt, oldest.messageIdHex, 2),
    );
    expect(older).toMatchObject({ versions: [{ plaintext: "first", messageIdHex: ids[0] }], hasMoreBefore: false });
  });

  it("by a token is in the history too", async () => {
    const { commands, scopeId, mine } = await chat(ana);
    await data(commands.editLocalMessageWithClientToken(scopeId, ana, "mine", "by token", [], "edit"));
    const page = await data(commands.messageEditHistory(scopeId, ana, mine, null, null, 100));
    expect(page.versions).toMatchObject([{ plaintext: "by token" }]);
  });

  it("is of a send that failed, too", async () => {
    const { backend, commands, scopeId, message } = await chat(ana);
    backend.failNextSend();
    await commands.sendTextWithClientToken(scopeId, ana, "fails", [], "fails");
    await vi.advanceTimersByTimeAsync(0);
    const status = await data(commands.timelineMessages(scopeId, { groupIdHex: ana, search: "fails" }));
    const id = status.messages[0]?.messageIdHex ?? "";
    expect(message(id)?.timeline.invalidationStatus).toBe("local_publish_failed");
    await data(commands.editMessage(scopeId, ana, id, "better"));
    expect(message(id)?.timeline.plaintext).toBe("better");
  });

  it("is only of an available message of one's own, with text", async () => {
    const { commands, scopeId, mine, theirs } = await chat(ana);
    const invalid = fail({ code: "InvalidEditTarget" });
    expect(await commands.editMessage(scopeId, ana, theirs, "text")).toEqual(invalid);
    expect(await commands.editMessage(scopeId, ana, missing, "text")).toEqual(invalid);
    expect(await commands.editMessage(scopeId, ana, mine, " ")).toMatchObject(runtimeError);
    await data(commands.deleteMessage(scopeId, ana, mine));
    expect(await commands.editMessage(scopeId, ana, mine, "late")).toEqual(invalid);
    expect(await data(commands.messageEditHistory(scopeId, ana, mine, null, null, 1))).toMatchObject({ versions: [] });
    for (const [at, id, limit] of [
      [1, null, 1],
      [null, mine, 1],
      [null, null, 0],
      [null, null, 101],
    ] as const) {
      expect(await commands.messageEditHistory(scopeId, ana, mine, at, id, limit)).toMatchObject(runtimeError);
    }
  });
});

describe("a deletion", () => {
  it("leaves a mark and no reactions", async () => {
    const { commands, scopeId, message, mine } = await chat(ana);
    await data(commands.reactToMessage(scopeId, ana, mine, "👍"));
    const deletion = idOf(await data(commands.deleteMessage(scopeId, ana, mine)));
    // Alice is an admin of this chat, and deletes as one.
    expect(message(mine)?.timeline).toMatchObject({
      deleted: true,
      deletionSource: "admin",
      deletedByMessageIdHex: deletion,
    });
    expect(message(mine)?.references.reactions.totalCount).toBe(0);
    expect(await data(commands.messageReactions(scopeId, ana, mine))).toEqual([]);
  });

  it("of somebody else's message is refused for who is no admin", async () => {
    const { commands, scopeId, message, mine, theirs } = await chat(bookClub);
    expect(await commands.deleteMessage(scopeId, bookClub, theirs)).toEqual(
      fail({
        code: "Runtime",
        details:
          "invalid app message payload: an available chat message and group admin authority are required to remove " +
          "another account's content",
      }),
    );
    expect(message(theirs)?.timeline).toMatchObject({ deleted: false, deletedByMessageIdHex: null });
    const deletion = idOf(await data(commands.deleteMessage(scopeId, bookClub, mine)));
    expect(message(mine)?.timeline).toMatchObject({
      deleted: true,
      deletionSource: "author",
      deletedByMessageIdHex: deletion,
    });
  });

  it("of somebody else's message is an admin's", async () => {
    const { commands, scopeId, message, theirs } = await chat(ana);
    const deletion = idOf(await data(commands.deleteMessage(scopeId, ana, theirs)));
    expect(message(theirs)?.timeline).toMatchObject({
      deleted: true,
      deletionSource: "admin",
      deletedByMessageIdHex: deletion,
    });
  });
});

describe("reactions", () => {
  it("are added once for each emoji, listed and taken back", async () => {
    const { commands, scopeId, message, theirs } = await chat(ana);
    const react = async (emoji: string) => {
      const sent = await data(commands.reactToMessage(scopeId, ana, theirs, emoji));
      if (sent === null) throw new Error("nothing was sent");
      return sent;
    };
    const thumb = idOf(await react("👍"));
    await react("👍");
    await react("🔥");
    expect(message(theirs)?.references.reactions).toMatchObject({ totalCount: 2, totalKinds: 2 });
    const all = await data(commands.messageReactions(scopeId, ana, theirs));
    expect(all).toHaveLength(2);
    expect(all.find(({ emoji }) => emoji === "👍")).toMatchObject({
      reactionMessageIdHex: thumb,
      targetMessageIdHex: theirs,
      sender: alice.accountIdHex,
    });
    await data(commands.unreactFromMessageMatching(scopeId, ana, theirs, "👍"));
    expect(message(theirs)?.references.reactions.items.map(({ emoji }) => emoji)).toEqual(["🔥"]);
    const none = fail({ code: "ReactionNotFound" });
    expect(await commands.unreactFromMessageMatching(scopeId, ana, theirs, "👍")).toEqual(none);
    await data(commands.unreactFromMessage(scopeId, ana, theirs));
    expect(message(theirs)?.references.reactions.totalCount).toBe(0);
    expect(await commands.unreactFromMessage(scopeId, ana, theirs)).toEqual(none);
  });

  it("keep those of others", async () => {
    const { commands, scopeId, last, message } = await chat(bookClub);
    const seeded = last().messages.find(({ references }) => references.reactions.totalCount === 2);
    const id = seeded?.timeline.messageIdHex ?? "";
    expect(await data(commands.messageReactions(scopeId, bookClub, id))).toHaveLength(2);
    await data(commands.unreactFromMessage(scopeId, bookClub, id));
    expect(message(id)?.references.reactions).toMatchObject({
      totalCount: 1,
      items: [{ emoji: "👍", count: 1, viewerReacted: false }],
    });
  });

  it.each([["nothing", ""], ["too much", "x".repeat(65)], ["control characters", "a\u0007"]])("refuse %s", async (_, emoji) => {
    const { commands, scopeId, theirs } = await chat(ana);
    expect(await commands.reactToMessage(scopeId, ana, theirs, emoji)).toMatchObject(runtimeError);
  });
});

describe("a poll", () => {
  it("is asked, voted in and counted", async () => {
    const { backend, commands, scopeId, message } = await chat(ana);
    const id = idOf(
      await data(commands.createPoll(scopeId, ana, "When?", ["Today", "Tomorrow"], "singleChoice", null, null)),
    );
    expect(message(id)?.timeline).toMatchObject({
      kind: 1068,
      plaintext: "When?",
      sourceMessageIdHex: id,
      poll: { question: "When?", pollType: "singleChoice", participants: 0, open: true, creator: alice.accountIdHex },
    });
    await data(commands.castPollVote(scopeId, ana, id, ["0"]));
    vi.advanceTimersByTime(1000);
    backend.receivePollVote(ana, id, bob.accountIdHex, ["1"]);
    vi.advanceTimersByTime(1000);
    await data(commands.castPollVote(scopeId, ana, id.toUpperCase(), ["1"]));
    expect(message(id)?.timeline.poll).toMatchObject({
      participants: 2,
      localSelection: ["1"],
      options: [
        { id: "0", label: "Today", votes: 0 },
        { id: "1", label: "Tomorrow", votes: 2 },
      ],
    });
    const first = await data(commands.pollVotes(scopeId, ana, id, null, null, 1));
    expect(first).toMatchObject({ votes: [{ voterAccountIdHex: bob.accountIdHex, optionIds: ["1"] }], hasMoreAfter: true });
    const [vote] = first.votes;
    if (!vote) throw new Error("no vote");
    expect(await data(commands.pollVotes(scopeId, ana, id, vote.votedAt, vote.voterAccountIdHex, 1))).toMatchObject({
      votes: [{ voterAccountIdHex: alice.accountIdHex }],
      hasMoreAfter: false,
    });
    for (const [at, voter, limit] of [
      [1, null, 1],
      [null, bob.accountIdHex, 1],
      [null, null, 0],
      [null, null, 101],
    ] as const) {
      expect(await commands.pollVotes(scopeId, ana, id, at, voter, limit)).toMatchObject(runtimeError);
    }
    expect(await data(commands.pollVotes(scopeId, ana, missing, null, null, 1))).toMatchObject({ votes: [] });
    expect(() => backend.receivePollVote(ana, id, carol.accountIdHex, ["7"])).toThrow();
  });

  it("takes several votes of a person and ends when it says", async () => {
    const { commands, scopeId, message, theirs } = await chat(ana);
    const endsAt = 1_800_000_600;
    const ask = commands.createPoll(scopeId, ana, "Which?", ["a", "b", "c"], "multipleChoice", 600, theirs.toUpperCase());
    const id = idOf(await data(ask));
    expect(message(id)?.timeline).toMatchObject({ replyToMessageIdHex: theirs, poll: { endsAt } });
    await data(commands.castPollVote(scopeId, ana, id, ["0", "2"]));
    for (const bad of [[], ["7"], ["0", "0"]]) {
      expect(await commands.castPollVote(scopeId, ana, id, bad)).toMatchObject(runtimeError);
    }
    vi.setSystemTime((endsAt + 1) * 1000);
    expect(await commands.castPollVote(scopeId, ana, id, ["1"])).toMatchObject(runtimeError);
    expect(message(id)?.timeline.poll?.localSelection).toEqual(["0", "2"]);
  });

  it("is closed by the window at its deadline, and voted in until then (polls/clock.rs)", async () => {
    const { commands, scopeId, message } = await chat(ana);
    const id = idOf(await data(commands.createPoll(scopeId, ana, "Now?", ["a", "b"], "singleChoice", 60, null)));
    await vi.advanceTimersByTimeAsync(0);
    expect(message(id)?.timeline).toMatchObject({ poll: { open: true }, actions: { vote: true } });
    await vi.advanceTimersByTimeAsync(60_999);
    expect(message(id)?.timeline.poll?.open).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(message(id)?.timeline).toMatchObject({ poll: { open: false }, actions: { vote: false } });
  });

  it("is refused when it is not well formed, and says what is wrong", async () => {
    const { commands, scopeId, last } = await chat(ana);
    const before = last().messages.length;
    const month = 31 * 24 * 60 * 60;
    const asked: [string, string[], PollIssue][] = [
      [" ", ["a", "b"], "missingQuestion"],
      ["q".repeat(1025), ["a", "b"], "questionTooLong"],
      ["q", ["a"], "tooFewOptions"],
      ["q", ["a", " "], "tooFewOptions"],
      ["q", Array.from({ length: 11 }, (_, index) => String(index)), "tooManyOptions"],
      ["q", ["a", "é".repeat(129)], "optionTooLong"],
      ["q", ["Café", "cafe"], "duplicateOption"],
    ];
    for (const [question, options, issue] of asked) {
      const answer = commands.createPoll(scopeId, ana, question, options, "singleChoice", null, null);
      expect(await answer).toEqual(fail({ code: "PollRefused", issue }));
    }
    expect(await commands.createPoll(scopeId, ana, "q", ["a", "b"], "singleChoice", month, null)).toMatchObject(runtimeError);
    expect(await commands.createPoll(scopeId, ana, "q", ["a", "b"], "singleChoice", null, "zz")).toMatchObject({
      error: { code: "InvalidHex" },
    });
    expect(last().messages).toHaveLength(before);
    const lunch = await data(commands.createPoll(scopeId, ana, " Lunch?\n", ["Tacos ", "", "Ramen"], "singleChoice", null, null));
    expect(last().messages.find(({ timeline }) => timeline.messageIdHex === idOf(lunch))?.timeline.poll).toMatchObject({
      question: "Lunch?",
      options: [{ label: "Tacos" }, { label: "Ramen" }],
    });
    expect(await commands.createPoll(scopeId, left, "q", ["a", "b"], "singleChoice", null, null)).toEqual(
      fail({ code: "GroupRemoved", groupIdHex: left }),
    );
  });
});

describe("the timer", () => {
  it("removes what expired, after a moment for clocks that differ", async () => {
    const { commands, scopeId, message, mine } = await chat(ana);
    expect(await data(commands.sweepExpiredRetention(scopeId))).toEqual({ groups: [] });
    await data(commands.updateMessageRetention(scopeId, ana, 30));
    const sent = await data(commands.sendTextWithClientToken(scopeId, ana, "short", [], "short"));
    expect(message(sent.messageIdHex)?.timeline).toMatchObject({
      retentionSeconds: 30,
      retentionExpiresAt: 1_800_000_030,
    });
    const sweep = async () => (await data(commands.sweepExpiredRetention(scopeId))).groups[0];
    expect(await sweep()).toMatchObject({ groupIdHex: ana, status: "noExpiredMessages" });
    vi.advanceTimersByTime(31_000);
    expect(await sweep()).toMatchObject({ status: "deferredClockSkew", prunedMessages: 0 });
    vi.advanceTimersByTime(5_000);
    expect(await sweep()).toMatchObject({ status: "pruned", prunedMessages: 1 });
    expect(message(sent.messageIdHex)).toBeUndefined();
    expect(message(mine)).toBeDefined();
    await data(commands.updateMessageRetention(scopeId, ana, 0));
    expect(await data(commands.sweepExpiredRetention(scopeId))).toEqual({ groups: [] });
  });

  it("waits for what was not read", async () => {
    const { backend, commands, scopeId, message } = await chat(ana);
    await data(commands.updateMessageRetention(scopeId, ana, 30));
    const one = backend.receiveMessage(ana, "one");
    const two = backend.receiveMessage(ana, "two");
    const sweep = async () => (await data(commands.sweepExpiredRetention(scopeId))).groups[0];
    vi.advanceTimersByTime(31_000);
    expect(await sweep()).toMatchObject({ status: "deferredClockSkew", prunedMessages: 0 });
    vi.advanceTimersByTime(5_000);
    expect(await sweep()).toMatchObject({ status: "deferredUnread", prunedMessages: 0 });
    await data(commands.markTimelineMessageRead(scopeId, ana, one));
    expect(await sweep()).toMatchObject({ status: "deferredUnread", prunedMessages: 0 });
    for (const id of [one, two]) expect(message(id)).toBeDefined();
    await data(commands.markTimelineMessageRead(scopeId, ana, two));
    expect(await sweep()).toMatchObject({ status: "pruned", prunedMessages: 2 });
    for (const id of [one, two]) expect(message(id)).toBeUndefined();
  });

  it("is obeyed in one group at once, too", async () => {
    const { backend, commands, scopeId, message } = await chat(ana);
    await data(commands.updateMessageRetention(scopeId, ana, 30));
    const id = backend.receiveMessage(ana, "short");
    vi.advanceTimersByTime(31_000);
    expect(await data(commands.secureDeleteExpired(scopeId, ana))).toMatchObject({ prunedMessages: 1 });
    expect(message(id)).toBeUndefined();
    expect(await commands.updateMessageRetention(scopeId, "abcd", 30)).toMatchObject({ status: "error" });
  });

  it("is set by an admin only", async () => {
    const { commands, scopeId } = await chat(ana);
    const all = [1, 2, 3, 4, 5].map((number) => commands.updateMessageRetention(scopeId, group(number), 30));
    const codes = (await Promise.all(all)).map((answer) => (answer.status === "error" ? answer.error.code : "ok"));
    expect(new Set(codes)).toEqual(new Set(["ok", "NotGroupAdmin"]));
  });

  it("tells which groups lost messages", async () => {
    const { backend } = await chat(ana);
    const seen: MessagesExpired[] = [];
    const stop = await backend.listen("messagesExpired", (event) => void seen.push(event));
    const event = { accountIdHex: alice.accountIdHex, groupIdsHex: [ana] };
    backend.emit("messagesExpired", event);
    stop();
    expect(seen).toEqual([event]);
  });
});

describe("a search", () => {
  it("finds text in one chat or all, and is paged", async () => {
    const { commands, scopeId, mine } = await chat(ana);
    const search = (query: Parameters<Commands["timelineMessages"]>[1]) => data(commands.timelineMessages(scopeId, query));
    expect((await search({ groupIdHex: ana, search: " MINE " })).messages).toMatchObject([{ messageIdHex: mine }]);
    expect((await search({ search: "mine" })).messages).toMatchObject([{ messageIdHex: mine }]);
    const page = await search({ groupIdHex: ana, limit: 2 });
    expect(page).toMatchObject({ hasMoreBefore: true, hasMoreAfter: false });
    const [first, second] = page.messages;
    if (!first || !second) throw new Error("no page");
    expect(second.messageIdHex).toBe(mine);
    const before = await search({ groupIdHex: ana, limit: 1, before: second.timelineAt, beforeMessageId: second.messageIdHex });
    expect(before.messages).toEqual([first]);
    const after = await search({ groupIdHex: ana, limit: 1, after: first.timelineAt, afterMessageId: first.messageIdHex });
    expect(after.messages).toEqual([second]);
    expect(await commands.timelineMessages(scopeId, { groupIdHex: "zz" })).toMatchObject(badHex);
    expect(await commands.timelineMessages(scopeId, { before: 1 })).toMatchObject(runtimeError);
  });
});

describe("a command", () => {
  it("refuses ids that are none", async () => {
    const { commands, scopeId } = await chat(ana);
    for (const id of ["", " ", "zz", "abcd"]) {
      const answers = await Promise.all([
        commands.editMessage(scopeId, ana, id, "text"),
        commands.deleteMessage(scopeId, ana, id),
        commands.reactToMessage(scopeId, ana, id, "👍"),
        commands.unreactFromMessage(scopeId, ana, id),
        commands.unreactFromMessageMatching(scopeId, ana, id, "👍"),
        commands.messageReactions(scopeId, ana, id),
        commands.messageEditHistory(scopeId, ana, id, null, null, 1),
        commands.castPollVote(scopeId, ana, id, ["0"]),
        commands.pollVotes(scopeId, ana, id, null, null, 1),
      ]);
      for (const answer of answers) expect(answer).toMatchObject(badHex);
    }
    expect(await commands.editMessage(scopeId, "zz", missing, "text")).toMatchObject(badHex);
    expect(await data(commands.retryGroupConvergence(scopeId, ana))).toMatchObject({ published: 0 });
  });

  it("is refused after a switch of accounts, and only what the user asks for works while the runtime is suspended", async () => {
    const { backend, commands, scopeId, mine } = await chat(ana);
    const waiting = () => [
      commands.messageReactions(scopeId, ana, mine),
      commands.messageEditHistory(scopeId, ana, mine, null, null, 1),
      commands.timelineMessages(scopeId, {}),
      commands.pollVotes(scopeId, ana, mine, null, null, 1),
      commands.secureDeleteExpired(scopeId, ana),
      commands.sweepExpiredRetention(scopeId),
    ];
    const asked = () => [
      commands.editMessage(scopeId, ana, mine, "text"),
      commands.reactToMessage(scopeId, ana, mine, "👍"),
      commands.unreactFromMessageMatching(scopeId, ana, mine, "👍"),
      commands.retryGroupConvergence(scopeId, ana),
      commands.updateMessageRetention(scopeId, ana, 30),
      commands.createPoll(scopeId, ana, "q", ["a", "b"], "singleChoice", null, null),
      commands.deleteMessage(scopeId, ana, mine),
    ];
    backend.setRuntimePhase("suspended");
    for (const answer of await Promise.all(waiting())) expect(answer).toMatchObject({ error: { code: "runtimeUnavailable" } });
    for (const answer of await Promise.all(asked())) expect(answer.status).toBe("ok");
    backend.setRuntimePhase("running");
    await commands.activateAccountScope(bob.npub);
    for (const answer of await Promise.all([...waiting(), ...asked()])) {
      expect(answer).toMatchObject({ error: { code: "scopeClosed" } });
    }
  });

  it("sends what Rust expects", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return null;
    });
    const { commands } = createTauriBackend();
    await commands.editMessage("1", "ab", "cd", "text");
    await commands.deleteMessage("1", "ab", "cd");
    await commands.reactToMessage("1", "ab", "cd", "👍");
    await commands.unreactFromMessage("1", "ab", "cd");
    await commands.unreactFromMessageMatching("1", "ab", "cd", "👍");
    await commands.retryGroupConvergence("1", "ab");
    await commands.messageReactions("1", "ab", "cd");
    await commands.messageEditHistory("1", "ab", "cd", 7, "ef", 10);
    await commands.timelineMessages("1", { search: "x" });
    await commands.updateMessageRetention("1", "ab", 30);
    await commands.secureDeleteExpired("1", "ab");
    await commands.sweepExpiredRetention("1");
    await commands.createPoll("1", "ab", "q", ["a", "b"], "multipleChoice", 60, "cd");
    await commands.castPollVote("1", "ab", "cd", ["0"]);
    await commands.pollVotes("1", "ab", "cd", null, null, 10);
    const at = { scopeId: "1", groupIdHex: "ab" };
    const target = { ...at, targetMessageIdHex: "cd" };
    expect(calls).toEqual([
      ["edit_message", { ...target, content: "text" }],
      ["delete_message", target],
      ["react_to_message", { ...target, emoji: "👍" }],
      ["unreact_from_message", target],
      ["unreact_from_message_matching", { ...target, emoji: "👍" }],
      ["retry_group_convergence", at],
      ["message_reactions", { ...at, messageIdHex: "cd" }],
      ["message_edit_history", { ...target, beforeEditedAt: 7, beforeMessageIdHex: "ef", limit: 10 }],
      ["timeline_messages", { scopeId: "1", query: { search: "x" } }],
      ["update_message_retention", { ...at, disappearingMessageSecs: 30 }],
      ["secure_delete_expired", at],
      ["sweep_expired_retention", { scopeId: "1" }],
      [
        "create_poll",
        { ...at, question: "q", options: ["a", "b"], pollType: "multipleChoice", lastsSeconds: 60, replyTo: "cd" },
      ],
      ["cast_poll_vote", { ...at, pollEventIdHex: "cd", optionIds: ["0"] }],
      ["poll_votes", { ...at, pollEventIdHex: "cd", afterVotedAt: null, afterVoterAccountIdHex: null, limit: 10 }],
    ]);
  });

  it("answers with its errors, typed, and the fake can fail in any of them", async () => {
    const error = fail({ code: "ReactionNotFound" });
    mockIPC(() => Promise.reject(error.error));
    expect(await createTauriBackend().commands.unreactFromMessage("1", "ab", "cd")).toEqual(error);
    const { backend, commands, scopeId, mine } = await chat(ana);
    backend.fail("deleteMessage", { code: "GroupDisbanding", groupIdHex: ana });
    expect(await commands.deleteMessage(scopeId, ana, mine)).toEqual(fail({ code: "GroupDisbanding", groupIdHex: ana }));
    expectTypeOf<
      Extract<Awaited<ReturnType<Commands["createPoll"]>>, { status: "error" }>["error"]
    >().toEqualTypeOf<OpenError>();
  });
});
