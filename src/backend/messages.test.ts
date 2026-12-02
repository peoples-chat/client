// SPDX-License-Identifier: AGPL-3.0-only
// Sends, drafts and read state over the fake, and what the real commands send. After the tests of MDK v0.19.0's
// crates/marmot-uniffi/src/commands/draft.rs and conversation_window.rs.
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import type { Commands, ConversationWindowUpdate, OpenCommandResult, OpenError, SelectedMessageDraft } from "./backend";
import { applyConversationUpdate, type ConversationState } from "./conversation";
import { createFakeBackend, fail, fakePeople } from "./fake";
import { createTauriBackend } from "./tauri";

const [alice, bob] = fakePeople;
if (!alice || !bob) throw new Error("the fake knows nobody");

beforeEach(() => void vi.useFakeTimers({ now: 1_800_000_000_000 }));
afterEach(() => {
  clearMocks();
  vi.useRealTimers();
});

const settle = () => vi.advanceTimersByTimeAsync(0);
const conflict = fail({ code: "MessageDraftRevisionConflict" });
const runtimeError = { status: "error", error: { code: "Runtime" } };
/** The fake numbers its chats in the order of its list. */
const group = (number: number) => number.toString(16).padStart(32, "0");
const ana = group(2);
const bookClub = group(3);
const ben = group(4);
const left = group(8);

async function data<Data>(answer: Promise<OpenCommandResult<Data>>): Promise<Data> {
  const result = await answer;
  if (result.status === "error") throw new Error(result.error.code);
  return result.data;
}

/** Alice's account with a window over a chat. */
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
  const opened = await data(
    commands.openConversationWindow(scopeId, groupIdHex, { type: "latest" }, null, 0, channel),
  );
  show(opened.snapshot);
  await settle();
  const last = () => {
    if (!state) throw new Error("no state");
    return state;
  };
  const message = (id: string) => last().messages.find(({ timeline }) => timeline.messageIdHex === id);
  return { backend, commands, scopeId, last, message };
}

describe("a send", () => {
  it("is shown at once, with its token, and then as published", async () => {
    const { commands, scopeId, message } = await chat(ana);
    const sent = await data(commands.sendTextWithClientToken(scopeId, ana.toUpperCase(), "hello", [], "token"));
    expect(sent.clientToken).toBe("token");
    expect(message(sent.messageIdHex)?.timeline).toMatchObject({
      plaintext: "hello",
      clientToken: "token",
      direction: "sent",
      sender: alice.accountIdHex,
      sourceMessageIdHex: null,
    });
    expect(await data(commands.localSendStatus(scopeId, ana, "token"))).toEqual({ type: "queued" });
    await settle();
    expect(message(sent.messageIdHex)?.timeline.sourceMessageIdHex).toBe(sent.messageIdHex);
    expect(await data(commands.localSendStatus(scopeId, ana, "token"))).toMatchObject({
      type: "completed",
      summary: { acceptDisposition: "published" },
    });
    expect(await data(commands.localSendStatus(scopeId, ana, "unknown"))).toBeNull();
  });

  it("is sent once for a token", async () => {
    const { commands, scopeId, last } = await chat(ana);
    const before = last().messages.length;
    const sent = await data(commands.sendTextWithClientToken(scopeId, ana, "hello", [], "token"));
    expect(await data(commands.sendTextWithClientToken(scopeId, ana, "hello", [], "token"))).toEqual(sent);
    expect(await commands.sendTextWithClientToken(scopeId, ana, "other", [], "token")).toMatchObject(runtimeError);
    expect(await commands.sendTextWithClientToken(scopeId, ana, "hello", [["a"]], "token")).toMatchObject(runtimeError);
    expect(last().messages).toHaveLength(before + 1);
    // Another chat's tokens are its own.
    await data(commands.sendTextWithClientToken(scopeId, ben, "other", [], "token"));
  });

  it("names the people it mentions and the message it answers", async () => {
    const { commands, scopeId, last, message } = await chat(bookClub);
    const target = last().messages[1]?.timeline;
    if (!target) throw new Error("no message");
    const text = `hi @${bob.npub}`;
    const emoji = ["emoji", "party", "https://example.com/party.png"];
    const answer = await data(
      commands.replyToMessageWithClientToken(scopeId, bookClub, target.messageIdHex.toUpperCase(), text, [emoji], "reply"),
    );
    const row = message(answer.messageIdHex);
    expect(row?.timeline).toMatchObject({
      replyToMessageIdHex: target.messageIdHex,
      replyPreview: { messageIdHex: target.messageIdHex, plaintext: target.plaintext },
      tags: [{ values: emoji }],
    });
    expect(row?.references).toMatchObject({ mentions: [bob.accountIdHex], replyAuthor: target.sender });
    expect(last().identities.has(bob.accountIdHex)).toBe(true);
  });

  it("is edited by its token", async () => {
    const { commands, scopeId, message } = await chat(ana);
    const sent = await data(commands.sendTextWithClientToken(scopeId, ana, "first", [], "send"));
    const edit = await data(commands.editLocalMessageWithClientToken(scopeId, ana, "send", "second", [], "edit"));
    expect(edit.messageIdHex).not.toBe(sent.messageIdHex);
    expect(message(sent.messageIdHex)?.timeline).toMatchObject({ plaintext: "second", edit: { editCount: 1 } });
    const again = await data(commands.editLocalMessageWithClientToken(scopeId, ana, "send", "second", [], "edit"));
    expect(again).toEqual(edit);
    for (const [original, content, tags, token] of [
      ["unknown", "text", [], "a"],
      ["send", " ", [], "a"],
      ["send", "text", [["e", "x"]], "a"],
      ["a", "text", [], "a"],
    ] as const) {
      const refused = commands.editLocalMessageWithClientToken(scopeId, ana, original, content, tags as unknown as string[][], token);
      expect(await refused).toMatchObject(runtimeError);
    }
  });

  const notFailed = { outcome: "notFailedSend", mediaCiphertextSha256: [], erasurePending: false };

  it.each([
    ["relays refuse", "refused", "engineOwned"],
    ["fails before MDK's engine has it", "rejected", "rejected"],
  ] as const)("that %s stays until it is discarded", async (_, how, status) => {
    const { backend, commands, scopeId, last, message } = await chat(ana);
    const send = () => commands.sendTextWithClientToken(scopeId, ana, "hello", [], "token");
    const before = last().messages;
    backend.failNextSend(how);
    const sent = await data(send());
    expect(await data(commands.discardFailedSend(scopeId, ana, sent.messageIdHex))).toEqual(notFailed);
    await settle();
    const failed = { invalidationStatus: "local_publish_failed", sourceMessageIdHex: null };
    expect(message(sent.messageIdHex)?.timeline).toMatchObject(failed);
    expect(await data(commands.localSendStatus(scopeId, ana, "token"))).toEqual({ type: status });
    // Sending it again takes a new token: with the same one nothing is sent.
    const again = await send();
    if (how === "refused") expect(again).toEqual({ status: "ok", data: sent });
    else expect(again).toMatchObject(runtimeError);
    await settle();
    expect(last().messages).toHaveLength(before.length + 1);
    expect(message(sent.messageIdHex)?.timeline).toMatchObject(failed);
    expect(await data(commands.discardFailedSend(scopeId, ana, sent.messageIdHex.toUpperCase()))).toEqual({
      ...notFailed,
      outcome: "discarded",
    });
    expect(last().messages).toEqual(before);
    expect(await data(commands.discardFailedSend(scopeId, ana, sent.messageIdHex))).toEqual(notFailed);
    // Its token went with it, so the same call is a new send.
    expect(await data(commands.localSendStatus(scopeId, ana, "token"))).toBeNull();
    const { messageIdHex } = await data(send());
    await settle();
    expect(message(messageIdHex)?.timeline).toMatchObject({ invalidationStatus: null, sourceMessageIdHex: messageIdHex });
  });

  it("that failed is not discarded while the engine may still send it", async () => {
    const { backend, commands, scopeId, last, message } = await chat(ana);
    backend.failNextSend();
    const { messageIdHex } = await data(commands.sendTextWithClientToken(scopeId, ana, "hello", [], "token"));
    await settle();
    const shown = last().messages;
    const discard = () => data(commands.discardFailedSend(scopeId, ana, messageIdHex));
    backend.holdDiscards(true);
    expect(await discard()).toEqual({ ...notFailed, outcome: "stillSending" });
    expect(last().messages).toEqual(shown);
    expect(await data(commands.localSendStatus(scopeId, ana, "token"))).toEqual({ type: "engineOwned" });
    // Others are still told apart.
    const other = shown[0]?.timeline.messageIdHex ?? "";
    expect(await data(commands.discardFailedSend(scopeId, ana, other))).toEqual(notFailed);
    backend.holdDiscards(false);
    expect(await discard()).toEqual({ ...notFailed, outcome: "discarded" });
    expect(message(messageIdHex)).toBeUndefined();
  });

  it.each<[string, string[][]]>([
    ["too many tags", Array.from({ length: 65 }, () => ["a"])],
    ["tags that are too long", [["t", "x".repeat(16 * 1024)]]],
    ["an attachment's tag", [["imeta", "url x"]]],
    ["an empty tag", [[]]],
    ["a reference to nothing", [["q"]]],
  ])("is refused with %s", async (_, tags) => {
    const { commands, scopeId } = await chat(ana);
    expect(await commands.sendTextWithClientToken(scopeId, ana, "text", tags, "a")).toMatchObject(runtimeError);
    expect(await data(commands.localSendStatus(scopeId, ana, "a"))).toBeNull();
  });

  it("is refused without a usable token, chat or message", async () => {
    const { commands, scopeId, last } = await chat(ana);
    const target = last().messages[0]?.timeline.messageIdHex ?? "";
    for (const token of ["", "x".repeat(129), "é".repeat(65)]) {
      expect(await commands.sendTextWithClientToken(scopeId, ana, "text", [], token)).toMatchObject(runtimeError);
    }
    expect(await commands.sendTextWithClientToken(scopeId, "zz", "text", [], "a")).toMatchObject({ error: { code: "InvalidHex" } });
    expect((await commands.sendTextWithClientToken(scopeId, "abcd", "text", [], "a")).status).toBe("error");
    expect(await commands.sendTextWithClientToken(scopeId, left, "text", [], "a")).toEqual(
      fail({ code: "GroupRemoved", groupIdHex: left }),
    );
    expect(await commands.replyToMessageWithClientToken(scopeId, ana, target, " ", [], "a")).toMatchObject(runtimeError);
    expect(await commands.replyToMessageWithClientToken(scopeId, ana, target, "text", [["e", target]], "a")).toMatchObject(
      runtimeError,
    );
    for (const id of ["", " ", "zz", "abcd"]) {
      const refused = { error: { code: "InvalidHex" } };
      expect(await commands.replyToMessageWithClientToken(scopeId, ana, id, "text", [], "a")).toMatchObject(refused);
      expect(await commands.discardFailedSend(scopeId, ana, id)).toMatchObject(refused);
      expect(await commands.markTimelineMessageRead(scopeId, ana, id)).toMatchObject(refused);
    }
  });
});

describe("a draft", () => {
  it("is what the chat list says, with the revision the window shows", async () => {
    const { commands, scopeId, last } = await chat(ben);
    const draft = await data(commands.selectedMessageDraft(scopeId, ben));
    expect(draft.draft?.content).toBe("I will be a bit");
    expect(last().draft).toEqual(draft);
    expect(await commands.selectedMessageDraft(scopeId, "abcd")).toEqual(fail({ code: "UnknownGroup", groupIdHex: "abcd" }));
    expect(await commands.selectedMessageDraft(scopeId, "zz")).toMatchObject({ error: { code: "InvalidHex" } });
  });

  it("is saved and cleared by its revision, and the window follows", async () => {
    const { commands, scopeId, last } = await chat(ana);
    const reply = last().messages[0]?.timeline.messageIdHex ?? "";
    const { revision } = last().draft;
    const save = (from: string, text: string, replyTo: string | null = null) =>
      commands.saveMessageDraftInputsIfRevision(scopeId, from, text, replyTo, []);
    const saved = await data(save(revision, "unsent", reply.toUpperCase()));
    expect(saved.draft).toMatchObject({ content: "unsent", replyToMessageIdHex: reply, groupIdHex: ana });
    expect(last().draft).toEqual(saved);

    expect(await save(revision, "unsent")).toEqual(conflict);
    expect(await commands.clearMessageDraftIfRevision(scopeId, revision)).toEqual(conflict);
    expect(await save("99", "unsent")).toEqual(conflict);
    expect(await save(saved.revision, "unsent", "abcd")).toMatchObject({ error: { code: "InvalidHex" } });
    expect(last().draft).toEqual(saved);

    const cleared = await data(commands.clearMessageDraftIfRevision(scopeId, saved.revision));
    expect(cleared.draft).toBeNull();
    expect(last().draft).toEqual(cleared);
    // An empty draft of before is not this empty one.
    expect(await save(revision, "late")).toEqual(conflict);
    expect((await save(cleared.revision, "new")).status).toBe("ok");
  });

  it("keeps the attachments it has and refuses those it has not", async () => {
    const { commands, scopeId, last } = await chat(ana);
    const { revision } = last().draft;
    const save = (inputs: Parameters<Commands["saveMessageDraftInputsIfRevision"]>[4]) =>
      commands.saveMessageDraftInputsIfRevision(scopeId, revision, "text", null, inputs);
    const invalid = { error: { code: "InvalidMessageDraft" } };
    expect(await save([{ type: "retained", id: "a" }])).toMatchObject(invalid);
    expect(await save([{ type: "removed", id: " " }])).toMatchObject(invalid);
    const twice = await save([
      { type: "removed", id: "a" },
      { type: "removed", id: "a" },
    ]);
    expect(twice).toMatchObject(invalid);
    expect((await save([{ type: "removed", id: "a" }])).status).toBe("ok");
  });

  it("is sent once, and what was typed since stays", async () => {
    const { commands, scopeId, last, message } = await chat(ana);
    const empty = last().draft.revision;
    expect(await commands.sendMessageDraftWithClientToken(scopeId, empty, "a")).toMatchObject({
      error: { code: "InvalidMessageDraft" },
    });
    const reply = last().messages[0]?.timeline.messageIdHex ?? "";
    const saved = await data(commands.saveMessageDraftInputsIfRevision(scopeId, empty, "from a draft", reply, []));
    expect(await commands.sendMessageDraftWithClientToken(scopeId, empty, "a")).toEqual(conflict);
    const sent = await data(commands.sendMessageDraftWithClientToken(scopeId, saved.revision, "draft"));
    expect(last().draft.draft).toBeNull();
    expect(message(sent.messageIdHex)?.timeline).toMatchObject({
      plaintext: "from a draft",
      clientToken: "draft",
      replyToMessageIdHex: reply,
    });

    const { revision } = last().draft;
    const typed = await data(commands.saveMessageDraftInputsIfRevision(scopeId, revision, "next", null, []));
    expect(await data(commands.sendMessageDraftWithClientToken(scopeId, saved.revision, "draft"))).toEqual(sent);
    expect(await commands.sendMessageDraftWithClientToken(scopeId, saved.revision, "second")).toEqual(conflict);
    expect(last().draft).toEqual(typed);
  });
});

describe("what was read", () => {
  it("is everything up to a message, and nothing goes back", async () => {
    const { backend, commands, scopeId, last } = await chat(bookClub);
    const ids = last().messages.map(({ timeline }) => timeline.messageIdHex);
    expect(last().readState).toMatchObject({ unreadCount: 3, firstUnreadMessageIdHex: ids.at(-3) });
    const mark = (id: string | undefined) => data(commands.markTimelineMessageRead(scopeId, bookClub, id ?? ""));
    expect(await mark(ids.at(-2)?.toUpperCase())).toMatchObject({
      groupIdHex: bookClub,
      unreadCount: 1,
      hasUnread: true,
      firstUnreadMessageIdHex: ids.at(-1),
      lastReadMessageIdHex: ids.at(-2),
    });
    expect(last().readState).toMatchObject({ unreadCount: 1, firstUnreadMessageIdHex: ids.at(-1) });
    for (const id of [ids[0], "00".repeat(32)]) {
      expect(await mark(id)).toMatchObject({ unreadCount: 1, lastReadMessageIdHex: ids.at(-2) });
    }
    // One's own message says that all before it was read.
    const own = await data(commands.sendTextWithClientToken(scopeId, bookClub, "mine", [], "own"));
    expect(last().readState.firstUnreadMessageIdHex).toBe(ids.at(-1));
    expect(await mark(own.messageIdHex)).toMatchObject({ unreadCount: 0, hasUnread: false, unreadMention: false });
    expect(last().readState).toMatchObject({ unreadCount: 0, firstUnreadMessageIdHex: null });
    expect(await data(commands.markTimelineMessageRead(scopeId, "abcd", "00".repeat(32)))).toBeNull();
    expect(backend.calls("markTimelineMessageRead")).toHaveLength(5);
  });
});

describe("a command", () => {
  it("is refused after a switch of accounts, and only what the user sends works while the runtime is suspended", async () => {
    const { backend, commands, scopeId, last } = await chat(ana);
    const { revision } = last().draft;
    const id = "ab".repeat(32);
    const waiting = () => [
      commands.localSendStatus(scopeId, ana, "a"),
      commands.selectedMessageDraft(scopeId, ana),
      commands.saveMessageDraftInputsIfRevision(scopeId, revision, "typed", null, []),
      commands.clearMessageDraftIfRevision(scopeId, revision),
      commands.markTimelineMessageRead(scopeId, ana, id),
    ];
    const asked = () => [
      commands.sendTextWithClientToken(scopeId, ana, "text", [], "a"),
      commands.replyToMessageWithClientToken(scopeId, ana, id, "text", [], "b"),
      commands.editLocalMessageWithClientToken(scopeId, ana, "a", "text", [], "c"),
      commands.discardFailedSend(scopeId, ana, id),
    ];
    backend.setRuntimePhase("suspended");
    for (const answer of await Promise.all(waiting())) expect(answer).toMatchObject({ error: { code: "runtimeUnavailable" } });
    for (const answer of await Promise.all(asked())) expect(answer.status).toBe("ok");
    backend.setRuntimePhase("running");

    await commands.activateAccountScope(bob.npub);
    const late = [...waiting(), ...asked(), commands.sendMessageDraftWithClientToken(scopeId, revision, "d")];
    for (const answer of await Promise.all(late)) expect(answer).toMatchObject({ error: { code: "scopeClosed" } });
    // The other account's draft is not reached by this one's revision.
    const other = await data(commands.activateAccountScope(bob.npub));
    expect(await commands.clearMessageDraftIfRevision(other.scopeId, revision)).toEqual(conflict);
  });

  it("sends what Rust expects", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return null;
    });
    const { commands } = createTauriBackend();
    await commands.sendTextWithClientToken("1", "ab", "text", [["emoji", "a"]], "token");
    await commands.replyToMessageWithClientToken("1", "ab", "cd", "text", [], "token");
    await commands.editLocalMessageWithClientToken("1", "ab", "token", "text", [], "edit");
    await commands.sendMessageDraftWithClientToken("1", "7", "token");
    await commands.localSendStatus("1", "ab", "token");
    await commands.discardFailedSend("1", "ab", "cd");
    await commands.selectedMessageDraft("1", "ab");
    await commands.saveMessageDraftInputsIfRevision("1", "7", "text", "cd", [{ type: "retained", id: "a" }]);
    await commands.clearMessageDraftIfRevision("1", "7");
    await commands.markTimelineMessageRead("1", "ab", "cd");
    const scopeId = "1";
    const groupIdHex = "ab";
    const clientToken = "token";
    const at = { scopeId, groupIdHex };
    expect(calls).toEqual([
      ["send_text_with_client_token", { ...at, text: "text", tags: [["emoji", "a"]], clientToken }],
      ["reply_to_message_with_client_token", { ...at, targetMessageIdHex: "cd", text: "text", tags: [], clientToken }],
      [
        "edit_local_message_with_client_token",
        { ...at, originalClientToken: "token", content: "text", tags: [], editClientToken: "edit" },
      ],
      ["send_message_draft_with_client_token", { scopeId, revision: "7", clientToken }],
      ["local_send_status", { ...at, clientToken }],
      ["discard_failed_send", { ...at, messageIdHex: "cd" }],
      ["selected_message_draft", at],
      [
        "save_message_draft_inputs_if_revision",
        {
          scopeId,
          revision: "7",
          content: "text",
          replyToMessageIdHex: "cd",
          mediaAttachments: [{ type: "retained", id: "a" }],
        },
      ],
      ["clear_message_draft_if_revision", { scopeId, revision: "7" }],
      ["mark_timeline_message_read", { ...at, messageIdHex: "cd" }],
    ]);
  });

  it("answers with its errors, typed, and the fake can fail in any of them", async () => {
    mockIPC(() => Promise.reject({ code: "GroupSendQueueFull", groupIdHex: "ab" }));
    const real = createTauriBackend();
    const full = fail({ code: "GroupSendQueueFull", groupIdHex: "ab" });
    expect(await real.commands.sendTextWithClientToken("1", "ab", "text", [], "token")).toEqual(full);
    const { backend, commands, scopeId } = await chat(ana);
    backend.fail("sendTextWithClientToken", { code: "GroupSendQueueFull", groupIdHex: "ab" });
    expect(await commands.sendTextWithClientToken(scopeId, ana, "text", [], "token")).toEqual(full);
    expectTypeOf<
      Extract<Awaited<ReturnType<Commands["sendMessageDraftWithClientToken"]>>, { status: "error" }>["error"]
    >().toEqualTypeOf<OpenError>();
    expectTypeOf<SelectedMessageDraft["revision"]>().toEqualTypeOf<string>();
    // The bytes of an attachment do not cross.
    expectTypeOf<Parameters<Commands["saveMessageDraftInputsIfRevision"]>[4][number]["type"]>().toEqualTypeOf<
      "retained" | "removed"
    >();
  });
});
