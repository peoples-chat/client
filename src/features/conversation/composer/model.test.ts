// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/ConversationDraftStoreTests.swift and
// OutgoingSendResponsivenessTests.swift (what is checked)
// The rules of the draft, of mentions and of sending are the core's (conversation/composer/keeper_tests.rs); here is what
// the screen shows of them, and when.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CommandError, ConversationMessage } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../../backend/fake";
import { seedChats } from "../../../backend/fake/chats";
import { loadDelays, saveDelay } from "../../../backend/fake/composer";
import { toasts } from "../../../ui";
import { onSharedOrSent } from "../../notifications/question";
import { createConversationWindow } from "../timeline/conversationWindow";
import { composerOf, createComposer } from "./model";
import { maxMessageLength } from "./sizeLimit";

const self = fakePeople[0]?.accountIdHex ?? "";
const [, ana] = fakePeople;
const groupOf = (title: string) => seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
const busy: CommandError = { code: "AccountWorkerBusy" };
const full: CommandError = { code: "GroupSendQueueFull", groupIdHex: "" };
const pass = (milliseconds = 0) => vi.advanceTimersByTimeAsync(milliseconds);

beforeEach(() => void vi.useFakeTimers({ now: new Date("2026-03-02T09:30:00Z") }));
afterEach(() => {
  toasts.dismiss();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function open(title = "Weekend trip", before?: (backend: FakeBackend) => void) {
  const backend = createFakeBackend();
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
  const groupIdHex = groupOf(title);
  before?.(backend);
  const conversation = createConversationWindow({ backend, scopeId, groupIdHex });
  conversation.start();
  const model = createComposer({ backend, scopeId, groupIdHex });
  const stop = model.follow();
  const messages = () => conversation.state().window?.messages ?? [];
  await pass();
  const draft = async () => (await unwrap(backend.commands.selectedMessageDraft(scopeId, groupIdHex))).draft;
  return { backend, scopeId, groupIdHex, model, stop, conversation, messages, draft };
}

const text = ({ timeline }: ConversationMessage) => timeline.plaintext;

describe("the outline", () => {
  test("stays the same object while only the text changes, so that typing redraws only the composer (#952)", async () => {
    const { model } = await open("Book club");
    const outline = model.outline();
    model.setText("Typing");
    model.setText("Typing on");
    await pass(saveDelay + 10);
    expect(model.state().text).toBe("Typing on");
    expect(model.outline()).toBe(outline);
    expect(model.outline()).not.toHaveProperty("text");

    model.setReply("a".repeat(64));
    expect(model.outline()).not.toBe(outline);
    expect(model.outline().replyTo).toBe(model.state().replyTo);
  });
});

describe("the draft", () => {
  test("is in the composer when the conversation opens", async () => {
    const { model, draft } = await open("Ben");
    expect(model.state().draft).toBe("ready");
    expect(model.state().text).not.toBe("");
    expect(model.state().text).toBe((await draft())?.content);
  });

  test("is told each change, and saved once the typing stops", async () => {
    const { model, backend, draft } = await open();
    for (const typed of ["H", "He", "Hel"]) {
      model.setText(typed);
      await pass(saveDelay - 1);
    }
    expect(backend.calls("editComposer").map(([, , , edit]) => edit)).toEqual(
      ["H", "He", "Hel"].map((typed) => ({ type: "text", text: typed })),
    );
    expect(backend.calls("saveMessageDraftInputsIfRevision")).toHaveLength(0);
    await pass(1);
    expect((await draft())?.content).toBe("Hel");
    model.setText("");
    await model.flush();
    expect(await draft()).toBeNull();
  });

  test("keeps the reply, also alone", async () => {
    const { model, messages, draft } = await open();
    const target = messages()[0]?.timeline.messageIdHex ?? "";
    model.setReply(target);
    await model.flush();
    expect(await draft()).toMatchObject({ content: "", replyToMessageIdHex: target });
    model.setReply(null);
    await model.flush();
    expect(await draft()).toBeNull();
  });

  test("holds the keys of who is mentioned, and shows names", async () => {
    const { model, backend, scopeId, groupIdHex, draft } = await open();
    const member = model.state().members.find(({ accountIdHex }) => accountIdHex === ana?.accountIdHex);
    expect(member).toMatchObject({ npub: ana?.npub });
    model.setText("Hi @a");
    model.pickMention({ ...member, accountIdHex: member?.accountIdHex ?? "", npub: "", displayName: "" });
    await model.flush();
    expect(model.state().text).toBe(`Hi @${member?.displayName} `);
    expect((await draft())?.content).toBe(`Hi @${ana?.npub} `);
    // Another page's composer shows the names too.
    const again = createComposer({ backend, scopeId, groupIdHex });
    again.follow();
    await pass();
    expect(again.state().text).toBe(`Hi @${member?.displayName} `);
  });

  test("is not taken in place of what was typed while it was read", async () => {
    let gate = { release() {} };
    const { model, draft } = await open("Ben", (backend) => {
      gate = backend.hold("selectedMessageDraft");
    });
    expect(model.state().draft).toBe("loading");
    model.setText("Mine");
    expect(model.send(true)).toBe(false);
    gate.release();
    await pass(saveDelay);
    expect(model.state()).toMatchObject({ draft: "ready", text: "Mine" });
    expect((await draft())?.content).toBe("Mine");
  });

  test("that cannot be read is said, and read again when the chat is shown again", async () => {
    const { model, stop, backend } = await open("Ben", (fake) => fake.fail("selectedMessageDraft", busy));
    expect(model.state().draft).toBe("failed");
    expect(toasts.active()?.title).toBe("Couldn’t load draft");
    stop();
    model.follow();
    await pass();
    expect(model.state().draft).toBe("ready");
    expect(model.state().text).not.toBe("");
    expect(backend.calls("selectedMessageDraft").length).toBeGreaterThan(1);
  });

  test("is read once the runtime runs", async () => {
    const { model, backend } = await open("Ben", (fake) => fake.setRuntimePhase("starting"));
    await pass(loadDelays.reduce((sum, delay) => sum + delay, 0));
    expect(model.state().draft).toBe("loading");
    backend.setRuntimePhase("running");
    await pass(4000);
    expect(model.state().draft).toBe("ready");
    expect(model.state().text).not.toBe("");
  });

  test("that changed elsewhere is a conflict the user ends", async () => {
    for (const keepsOwn of [true, false]) {
      const { model, backend, scopeId, groupIdHex, draft } = await open();
      const { revision } = await unwrap(backend.commands.selectedMessageDraft(scopeId, groupIdHex));
      await unwrap(backend.commands.saveMessageDraftInputsIfRevision(scopeId, revision, "Theirs", null, []));
      model.setText("Mine");
      await pass(saveDelay);
      expect(model.state()).toMatchObject({ conflicted: true, text: "Mine" });
      expect((await draft())?.content).toBe("Theirs");
      await model.resolveConflict(keepsOwn);
      await pass(saveDelay);
      expect(model.state()).toMatchObject({ conflicted: false, text: keepsOwn ? "Mine" : "Theirs" });
      expect((await draft())?.content).toBe(keepsOwn ? "Mine" : "Theirs");
    }
  });

  test("of a conversation that is opened again is the same composer's", async () => {
    const { backend, scopeId, groupIdHex } = await open();
    const first = composerOf({ backend, scopeId, groupIdHex });
    expect(composerOf({ backend, scopeId, groupIdHex })).toBe(first);
    expect(composerOf({ backend, scopeId: "another", groupIdHex })).not.toBe(first);
  });

  test("outlives its screen: the next one shows what was written", async () => {
    const { model, stop, backend, scopeId, groupIdHex } = await open();
    model.setText("Not saved yet");
    stop();
    await pass();
    const next = createComposer({ backend, scopeId, groupIdHex });
    next.follow();
    await pass();
    expect(next.state().text).toBe("Not saved yet");
  });
});

/** The rows of messages on their way, which the core lays over MDK's (conversation/outgoing.rs). */
const onTheWay = (messages: ConversationMessage[]) => messages.filter(({ outgoing }) => outgoing !== null);

describe("sending", () => {
  test("hands the text to the core and empties the composer at once; MDK's row takes the place of the core's", async () => {
    const { model, backend, messages, draft, scopeId, groupIdHex } = await open();
    const gate = backend.hold("sendOutgoingText");
    model.setText("  Hello\nthere ");
    expect(model.send(true)).toBe(true);
    expect(model.state()).toMatchObject({ text: "", replyTo: null });
    await pass();
    // What the core said before the Send is not shown again.
    expect(model.state().text).toBe("");
    const [call] = backend.calls("sendOutgoingText");
    expect(call?.slice(0, 4)).toEqual([scopeId, groupIdHex, "Hello\nthere", null]);
    gate.release();
    await pass(saveDelay);
    expect(messages().filter((message) => text(message) === "Hello\nthere")).toHaveLength(1);
    expect(onTheWay(messages())).toEqual([]);
    expect(messages().at(-1)?.timeline).toMatchObject({ plaintext: "Hello\nthere", mine: true, clientToken: call?.[5] });
    // The draft let go of it.
    expect(await draft()).toBeNull();
  });

  test("answers the message it is a reply to", async () => {
    const { model, backend, messages } = await open();
    const target = messages()[1];
    model.setReply(target?.timeline.messageIdHex ?? null);
    model.setText("Yes");
    model.send(true);
    await pass();
    expect(backend.calls("sendOutgoingText")[0]?.[3]).toBe(target?.timeline.messageIdHex);
    expect(messages().at(-1)?.timeline.replyToMessageIdHex).toBe(target?.timeline.messageIdHex);
  });

  test("keeps the order, and what is typed meanwhile", async () => {
    const { model, messages, draft } = await open();
    for (const typed of ["One", "Two", "Three"]) {
      model.setText(typed);
      model.send(true);
    }
    model.setText("Next");
    await pass(saveDelay);
    expect(messages().slice(-3).map(text)).toEqual(["One", "Two", "Three"]);
    expect(model.state().text).toBe("Next");
    expect((await draft())?.content).toBe("Next");
  });

  test("sends nothing that is blank, where MDK does not allow it, or too long", async () => {
    const { model, backend } = await open();
    model.setText(" \n ");
    expect(model.send(true)).toBe(false);
    model.setText("Hello");
    expect(model.send(false)).toBe(false);
    const long = "👩‍👩‍👧".repeat(maxMessageLength + 2);
    model.setText(long);
    await pass();
    expect(model.overage()).toBe(2);
    expect(model.send(true)).toBe(false);
    expect(model.state().text).toBe(long);
    expect(toasts.active()).toMatchObject({ title: "Message too long", message: "Shorten your message, then send again." });
    model.setText("👩‍👩‍👧".repeat(maxMessageLength));
    await pass();
    expect(model.overage()).toBeNull();
    expect(backend.calls("sendOutgoingText")).toEqual([]);
  });

  test("of a text too long that was typed just now is refused by the core, and it stays", async () => {
    const { model } = await open();
    const long = "x".repeat(maxMessageLength + 1);
    model.setText(long);
    expect(model.send(true)).toBe(true);
    await pass();
    expect(model.state().text).toBe(long);
    expect(toasts.active()?.title).toBe("Message too long");
  });

  test("is the moment a new account is asked to allow notifications, once the core took it, and not when refused (#397)", async () => {
    const { model, backend } = await open();
    const told = vi.fn();
    const stop = onSharedOrSent(told);
    backend.fail("sendOutgoingText", { code: "UserBlocked" });
    model.setText("Refused");
    model.send(true);
    await pass();
    expect(told).not.toHaveBeenCalled();
    model.setText("Hello");
    model.send(true);
    await pass();
    expect(told).toHaveBeenCalledOnce();
    stop();
  });

  test("counts the text as the core does, with the keys of who is mentioned", async () => {
    const { model } = await open();
    const member = model.state().members[0];
    model.setText(`@${member?.displayName.slice(0, 1)}`);
    model.pickMention({ accountIdHex: member?.accountIdHex ?? "", npub: "", displayName: "" });
    await pass();
    const named = model.state().text;
    model.setText(`${named}${"x".repeat(maxMessageLength - named.length)}`);
    await pass();
    expect(model.overage()).toBe(`@${member?.npub} `.length - named.length);
  });
});

describe("a send the core refuses", () => {
  test("is in the composer again, with its answer, and is said", async () => {
    const { model, backend, messages, draft } = await open();
    const target = messages()[0]?.timeline.messageIdHex ?? null;
    backend.fail("sendOutgoingText", full);
    model.setReply(target);
    model.setText("Hello");
    model.send(true);
    expect(model.state().text).toBe("");
    await pass(saveDelay);
    expect(model.state()).toMatchObject({ text: "Hello", replyTo: target });
    expect(toasts.active()?.title).toBe("Send failed");
    expect(onTheWay(messages())).toEqual([]);
    // It survives the app.
    expect((await draft())?.content).toBe("Hello");
  });

  test("for its size says so", async () => {
    const { model, backend } = await open();
    backend.fail("sendOutgoingText", { code: "MessageTooLong", maximum: maxMessageLength });
    model.setText("Long");
    model.send(true);
    await pass();
    expect(model.state().text).toBe("Long");
    expect(toasts.active()).toMatchObject({ title: "Message too long", message: "Shorten your message, then send again." });
  });

  test("that did not reach it is put back here, and the core is told", async () => {
    const { model, backend, messages, draft } = await open();
    const target = messages()[0]?.timeline.messageIdHex ?? null;
    backend.fail("sendComposer", { code: "UserBlocked" });
    model.setReply(target);
    model.setText("Hello");
    model.send(true);
    expect(model.state().text).toBe("");
    await pass(saveDelay);
    expect(model.state()).toMatchObject({ text: "Hello", replyTo: target });
    expect(toasts.active()?.title).toBe("Send failed");
    expect(await draft()).toMatchObject({ content: "Hello", replyToMessageIdHex: target });
    // The core shows it again from now on.
    model.setText("Hello again");
    await model.flush();
    expect(model.state().text).toBe("Hello again");
  });

  test("leaves what was typed since", async () => {
    const { model, backend } = await open();
    backend.fail("sendOutgoingText", full);
    model.setText("First");
    model.send(true);
    model.setText("Newer");
    await pass();
    expect(model.state().text).toBe("Newer");
    expect(toasts.active()?.title).toBe("Send failed");
  });
});

describe("a draft that changed elsewhere", () => {
  test("keeps the own one, and saves it again when the back end was busy", async () => {
    const { model, backend, scopeId, groupIdHex, draft } = await open();
    const { revision } = await unwrap(backend.commands.selectedMessageDraft(scopeId, groupIdHex));
    await unwrap(backend.commands.saveMessageDraftInputsIfRevision(scopeId, revision, "Theirs", null, []));
    model.setText("Mine");
    await pass(saveDelay);
    expect(model.state().conflicted).toBe(true);
    backend.fail("saveMessageDraftInputsIfRevision", busy);
    await model.resolveConflict(true);
    await pass(saveDelay);
    // Busy is no conflict: nothing is asked, and what was typed stays to be saved.
    expect(model.state().conflicted).toBe(false);
    expect(model.state().text).toBe("Mine");
    expect((await draft())?.content).toBe("Theirs");
    await model.flush();
    expect((await draft())?.content).toBe("Mine");
  });
});

describe("a change of the draft's attachments", () => {
  test("gets the draft with what was typed saved, and the composer reads it again after", async () => {
    const { model, backend } = await open();
    model.setText("With a file");
    const seen = await model.changeDraft(async (current) => {
      expect(current.draft?.content).toBe("With a file");
      // Nothing else changes the draft meanwhile.
      model.setText("Later");
      await pass(saveDelay * 2);
      expect(backend.calls("saveMessageDraftInputsIfRevision")).toHaveLength(1);
      return current.revision;
    });
    expect(seen).toEqual(expect.any(String));
    await pass(saveDelay);
    expect(backend.calls("saveMessageDraftInputsIfRevision")).toHaveLength(2);
  });
});

describe("a text another feature made (#1008, sendPreparedComposerText)", () => {
  const place = "https://maps.apple.com/?ll=1,2";

  test("goes out as it is, as an answer, and leaves what is typed and its draft alone", async () => {
    const { model, backend, messages, draft } = await open("Book club");
    const target = messages()[0]?.timeline.messageIdHex ?? null;
    model.setText("Still typing");
    model.setReply(target);
    await model.flush();
    expect(model.sendText(place, true)).toBe(true);
    expect(model.state()).toMatchObject({ text: "Still typing", replyTo: null });
    await pass(saveDelay);
    expect(backend.calls("sendOutgoingText").map(([, , sent, replyTo]) => [sent, replyTo])).toEqual([[place, target]]);
    expect(messages().at(-1)?.timeline.plaintext).toBe(place);
    expect(model.state()).toMatchObject({ text: "Still typing", replyTo: null });
    expect((await draft())?.content).toBe("Still typing");
  });

  test("is not sent where MDK does not allow it, nor when it is empty or too long", async () => {
    const { model, backend } = await open("Book club");
    expect(model.sendText(place, false)).toBe(false);
    expect(model.sendText("", true)).toBe(false);
    expect(model.sendText("x".repeat(maxMessageLength + 1), true)).toBe(false);
    await pass();
    expect(backend.calls("sendOutgoingText")).toEqual([]);
  });

  test("that is refused is said, and nothing is put in the composer", async () => {
    const { model, backend } = await open("Book club");
    backend.fail("sendOutgoingText", full);
    expect(model.sendText(place, true)).toBe(true);
    await pass();
    expect(model.state().text).toBe("");
    expect(toasts.active()?.title).toBe("Send failed");
  });
});
