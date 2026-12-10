// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/ConversationDraftStoreTests.swift and
// OutgoingSendResponsivenessTests.swift (what is checked)
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CommandError, ConversationMessage } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../../backend/fake";
import { seedChats } from "../../../backend/fake/chats";
import { toasts } from "../../../ui";
import { onSharedOrSent } from "../../notifications/question";
import { createConversationWindow } from "../timeline/conversationWindow";
import { composerOf, createComposer, loadDelays, releaseComposer, saveDelay, warmUpChecks, warmUpDelay } from "./model";
import { pendingIdOf, withPending } from "./optimistic";
import { maxMessageLength } from "./sizeLimit";

const self = fakePeople[0]?.accountIdHex ?? "";
const [, ana, ben] = fakePeople;
const groupOf = (title: string) => seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
const busy: CommandError = { code: "AccountWorkerBusy" };
const tooLarge: CommandError = { code: "EventTooLarge", artifact: "applicationMessage", sizeClass: "from64To128Kib" };
const timedOut: CommandError = { code: "AccountWorkerResponseTimedOut" } as CommandError;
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
  const messages = () => conversation.state().window?.messages ?? [];
  conversation.subscribe(() => model.observe(messages()));
  await pass();
  const draft = async () => (await unwrap(backend.commands.selectedMessageDraft(scopeId, groupIdHex))).draft;
  const shown = () => {
    const { window } = conversation.state();
    return window ? withPending(window, model.state().pending, self, groupIdHex).messages : [];
  };
  return { backend, scopeId, groupIdHex, model, conversation, messages, shown, draft };
}

const text = ({ timeline }: ConversationMessage) => timeline.plaintext;
const overlays = (messages: ConversationMessage[]) => messages.filter(({ timeline }) => pendingIdOf(timeline.messageIdHex) !== null);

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

  test("is saved once the typing stops, and cleared when nothing is left", async () => {
    const { model, backend, draft } = await open();
    for (const typed of ["H", "He", "Hel"]) {
      model.setText(typed);
      await pass(saveDelay - 1);
    }
    expect(backend.calls("saveMessageDraftInputsIfRevision")).toHaveLength(0);
    await pass(1);
    expect(backend.calls("saveMessageDraftInputsIfRevision")).toHaveLength(1);
    expect((await draft())?.content).toBe("Hel");
    model.setText("");
    await pass(saveDelay);
    expect(backend.calls("clearMessageDraftIfRevision")).toHaveLength(1);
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
    const { model, scopeId, groupIdHex, backend, draft } = await open();
    const members = [{ accountIdHex: ana?.accountIdHex ?? "", npub: ana?.npub ?? "", displayName: "Ana" }];
    model.setMembers(members);
    model.setText("Hi @a");
    model.pickMention(members[0] ?? { accountIdHex: "", npub: "", displayName: "" });
    await model.flush();
    expect((await draft())?.content).toBe(`Hi @${ana?.npub} `);
    const again = createComposer({ backend, scopeId, groupIdHex });
    await pass();
    // It waits for the names.
    expect(again.state().draft).toBe("loading");
    again.setMembers(members);
    await pass();
    expect(again.state().text).toBe("Hi @Ana ");
  });

  test("does not replace what was typed while it was read", async () => {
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

  test("is read again while the runtime is not there, and only then", async () => {
    const { model, backend } = await open("Ben", (fake) => fake.setRuntimePhase("starting"));
    const total = loadDelays.reduce((sum, delay) => sum + delay, 0);
    await pass(total);
    expect(backend.calls("selectedMessageDraft")).toHaveLength(loadDelays.length + 1);
    expect(model.state().draft).toBe("failed");
    expect(toasts.active()?.title).toBe("Couldn’t load draft");
    backend.setRuntimePhase("running");
    model.runtimeRunning();
    await pass();
    expect(model.state().draft).toBe("ready");
    expect(model.state().text).not.toBe("");

    const other = await open("Ben", (fake) => fake.fail("selectedMessageDraft", busy));
    expect(other.model.state().draft).toBe("failed");
    expect(other.backend.calls("selectedMessageDraft")).toHaveLength(1);
  });

  test("is saved when the runtime is back", async () => {
    const { model, backend, draft } = await open();
    backend.setRuntimePhase("suspended");
    model.setText("Later");
    await pass(saveDelay);
    backend.setRuntimePhase("running");
    expect(await draft()).toBeNull();
    model.runtimeRunning();
    await pass();
    expect((await draft())?.content).toBe("Later");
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
});

describe("a composer whose screen is gone", () => {
  test("is dropped when idle, and the next one reads the saved draft", async () => {
    const { backend, scopeId, groupIdHex } = await open("Ben");
    const place = { backend, scopeId, groupIdHex };
    const first = composerOf(place);
    await pass();
    first.setText("Saved");
    await first.flush();
    expect(first.idle()).toBe(true);
    expect(releaseComposer(place, first)).toBe(true);
    const next = composerOf(place);
    expect(next).not.toBe(first);
    await pass();
    expect(next.state().text).toBe("Saved");
  });

  test("stays while it is shown, holds unsaved text, is reading, or has a send on its way or failed", async () => {
    const { backend, scopeId, groupIdHex } = await open();
    const place = { backend, scopeId, groupIdHex };
    const composer = composerOf(place);
    // Reading the draft.
    expect(composer.idle()).toBe(false);
    await pass();

    const stop = composer.subscribe(() => {});
    expect(releaseComposer(place, composer)).toBe(false);
    stop();

    composer.setText("Unsaved");
    expect(releaseComposer(place, composer)).toBe(false);
    await composer.flush();

    const gate = backend.hold("sendMessageDraftWithClientToken");
    expect(composer.send(true)).toBe(true);
    expect(releaseComposer(place, composer)).toBe(false);
    backend.fail("sendMessageDraftWithClientToken", busy);
    gate.release();
    await pass(1000);
    expect(composer.state().pending.length).toBeGreaterThan(0);
    expect(releaseComposer(place, composer)).toBe(false);
    expect(composerOf(place)).toBe(composer);
  });
});

describe("sending", () => {
  test("shows the row and empties the composer at once, and MDK's row takes its place", async () => {
    const { model, backend, shown, messages, draft } = await open();
    const gate = backend.hold("sendMessageDraftWithClientToken");
    model.setText("  Hello\nthere ");
    const before = shown().length;
    expect(model.send(true)).toBe(true);
    expect(model.state()).toMatchObject({ text: "", replyTo: null });
    expect(shown()).toHaveLength(before + 1);
    expect(shown().at(-1)?.timeline).toMatchObject({ plaintext: "Hello\nthere", direction: "sent", sender: self, sourceMessageIdHex: null });
    await pass(1000);
    gate.release();
    await pass();
    expect(overlays(shown())).toEqual([]);
    expect(model.state().pending).toEqual([]);
    expect(messages().at(-1)?.timeline.plaintext).toBe("Hello\nthere");
    expect(messages().filter((message) => text(message) === "Hello\nthere")).toHaveLength(1);
    expect(await draft()).toBeNull();
  });

  test("answers the message it is a reply to", async () => {
    const { model, messages, shown } = await open();
    const target = messages()[1];
    model.setReply(target?.timeline.messageIdHex ?? null);
    model.setText("Yes");
    model.send(true);
    expect(shown().at(-1)?.timeline.replyPreview?.plaintext).toBe(target?.timeline.plaintext);
    await pass();
    expect(messages().at(-1)?.timeline.replyToMessageIdHex).toBe(target?.timeline.messageIdHex);
  });

  test("keeps the order, and what is typed meanwhile", async () => {
    const { model, backend, messages, shown, draft } = await open();
    const gate = backend.hold("sendMessageDraftWithClientToken");
    for (const typed of ["One", "Two", "Three"]) {
      model.setText(typed);
      model.send(true);
    }
    model.setText("Next");
    await pass(saveDelay * 4);
    expect(overlays(shown()).map(text)).toEqual(["One", "Two", "Three"]);
    // Nothing that is written may replace the draft a send is about to take.
    expect((await draft())?.content).toBe("One");
    gate.release();
    await pass(saveDelay);
    expect(messages().slice(-3).map(text)).toEqual(["One", "Two", "Three"]);
    expect(overlays(shown())).toEqual([]);
    expect(model.state().text).toBe("Next");
    expect((await draft())?.content).toBe("Next");
  });

  test("sends nothing that is blank, refused by MDK, or too long", async () => {
    const { model, backend } = await open();
    model.setText(" \n ");
    expect(model.send(true)).toBe(false);
    model.setText("Hello");
    expect(model.send(false)).toBe(false);
    const long = "👩‍👩‍👧".repeat(maxMessageLength + 2);
    model.setText(long);
    expect(model.overage()).toBe(2);
    expect(model.send(true)).toBe(false);
    expect(model.state().text).toBe(long);
    expect(toasts.active()).toMatchObject({ title: "Message too long", message: "Shorten your message, then send again." });
    model.setText("👩‍👩‍👧".repeat(maxMessageLength));
    expect(model.overage()).toBeNull();
    await pass();
    expect(backend.calls("sendMessageDraftWithClientToken")).toEqual([]);
  });

  test("works while the runtime is suspended, and the draft goes", async () => {
    const { model, backend, messages, draft } = await open();
    model.setText("Wake");
    await model.flush();
    backend.setRuntimePhase("suspended");
    model.setText("Wake up");
    model.send(true);
    await pass();
    expect(backend.calls("sendTextWithClientToken")).toHaveLength(1);
    expect(model.state().pending[0]?.phase).toBe("accepted");
    backend.setRuntimePhase("running");
    model.runtimeRunning();
    await pass(saveDelay);
    expect(await draft()).toBeNull();
    await pass(10_000);
    expect(messages().map(text)).toContain("Wake up");
  });

  test("is the moment a new account is asked to allow notifications, once MDK took it, and not when refused (#397)", async () => {
    const { model, backend } = await open();
    const told = vi.fn();
    const stop = onSharedOrSent(told);
    backend.fail("sendMessageDraftWithClientToken", { code: "UserBlocked" });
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

  test("counts the text as it is sent", async () => {
    const { model } = await open();
    model.setMembers([{ accountIdHex: "", npub: ben?.npub ?? "", displayName: "Ben" }]);
    model.setText(`@Ben ${"x".repeat(maxMessageLength - 5)}`);
    expect(model.overage()).toBe(60);
  });
});

describe("a send that fails", () => {
  test("stays, is said, and can be tried again in its row", async () => {
    const { model, backend, messages, shown, draft } = await open();
    backend.fail("sendMessageDraftWithClientToken", { code: "UserBlocked" });
    model.setText("Hello");
    model.send(true);
    const id = shown().at(-1)?.timeline.messageIdHex;
    await pass(saveDelay);
    expect(shown().at(-1)?.timeline).toMatchObject({ messageIdHex: id, plaintext: "Hello", invalidationStatus: "local_publish_failed" });
    expect(toasts.active()?.title).toBe("Send failed");
    expect(model.state().text).toBe("");
    // It survives the app.
    expect((await draft())?.content).toBe("Hello");
    const [send] = model.state().pending;
    await model.retry(send?.id ?? "", () => true);
    await pass(saveDelay);
    expect(messages().filter((message) => text(message) === "Hello")).toHaveLength(1);
    expect(overlays(shown())).toEqual([]);
    expect(await draft()).toBeNull();
    const tokens = backend.calls("sendTextWithClientToken").map((call) => call[4]);
    expect(tokens).not.toContain(send?.clientToken);
  });

  test("can be discarded, with its draft", async () => {
    const { model, backend, shown, draft } = await open();
    backend.fail("sendMessageDraftWithClientToken", { code: "UserBlocked" });
    model.setText("Hello");
    model.send(true);
    await pass();
    model.discard(model.state().pending[0]?.id ?? "");
    await pass(saveDelay);
    expect(overlays(shown())).toEqual([]);
    expect(await draft()).toBeNull();
  });

  test("is in the composer again when the conversation is opened again", async () => {
    const { model, backend } = await open();
    backend.fail("sendMessageDraftWithClientToken", { code: "UserBlocked" });
    model.setText("Hello");
    model.send(true);
    await pass();
    model.opened();
    await pass();
    expect(model.state()).toMatchObject({ text: "Hello", pending: [] });
  });

  test("waits for the network and for MDK before it is tried again", async () => {
    const { model, backend } = await open();
    backend.fail("sendMessageDraftWithClientToken", { code: "UserBlocked" });
    model.setText("Hello");
    model.send(true);
    await pass();
    const id = model.state().pending[0]?.id ?? "";
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    await model.retry(id, () => true);
    expect(toasts.active()?.title).toBe("You're offline. Try again once you're connected.");
    vi.stubGlobal("navigator", { ...navigator, onLine: true });
    await model.retry(id, () => false);
    expect(toasts.active()?.title).toBe("Send failed");
    expect(model.state().pending[0]?.phase).toBe("failed");
    expect(backend.calls("sendTextWithClientToken")).toEqual([]);
  });

  test("waits for a runtime that is starting, and is tried once however often it is pressed", async () => {
    const { model, backend } = await open();
    backend.fail("sendMessageDraftWithClientToken", { code: "UserBlocked" });
    model.setText("Hello");
    model.send(true);
    await pass();
    const id = model.state().pending[0]?.id ?? "";
    backend.setRuntimePhase("starting");
    const presses = [model.retry(id, () => true), model.retry(id, () => true)];
    await pass(warmUpDelay * 2);
    expect(backend.calls("sendTextWithClientToken")).toEqual([]);
    backend.setRuntimePhase("running");
    await pass(warmUpDelay);
    await Promise.all(presses);
    expect(backend.calls("sendTextWithClientToken")).toHaveLength(1);
  });

  test("does not wait long for the runtime", async () => {
    const { model, backend } = await open();
    backend.fail("sendMessageDraftWithClientToken", { code: "UserBlocked" });
    model.setText("Hello");
    model.send(true);
    await pass();
    backend.setRuntimePhase("starting");
    const retried = model.retry(model.state().pending[0]?.id ?? "", () => true);
    await pass(warmUpDelay * warmUpChecks);
    await retried;
    expect(backend.calls("runtimeState")).toHaveLength(warmUpChecks);
    expect(backend.calls("sendTextWithClientToken")).toHaveLength(1);
  });

  async function failed(...texts: string[]) {
    const opened = await open();
    opened.backend.fail("sendMessageDraftWithClientToken", { code: "UserBlocked" }, texts.length);
    for (const typed of texts) {
      opened.model.setText(typed);
      opened.model.send(true);
      await pass(saveDelay);
    }
    expect((await opened.draft())?.content).toBe(texts.at(-1));
    return opened;
  }

  test("does not keep what was saved after it and deleted", async () => {
    const { model, draft } = await failed("Hello");
    model.setText("x");
    await pass(saveDelay);
    expect((await draft())?.content).toBe("x");
    model.setText("");
    await pass(saveDelay);
    expect(await draft()).toBeNull();
    expect(model.state().pending).toHaveLength(1);
  });

  test("goes from the draft when it is discarded, also while another one failed", async () => {
    const { model, draft } = await failed("One", "Two");
    const [one, two] = model.state().pending;
    model.discard(two?.id ?? "");
    await pass(saveDelay);
    expect(await draft()).toBeNull();
    expect(model.state().pending.map(({ id }) => id)).toEqual([one?.id]);
  });

  test("stays in the draft when the other one is discarded", async () => {
    const { model, draft } = await failed("One", "Two");
    model.discard(model.state().pending[0]?.id ?? "");
    await pass(saveDelay);
    expect((await draft())?.content).toBe("Two");
  });

  test("is in the composer again also after something was typed and deleted at once", async () => {
    const { model, draft } = await failed("Hello");
    model.setText("x");
    model.setText("");
    await pass(saveDelay);
    expect((await draft())?.content).toBe("Hello");
    model.opened();
    await pass();
    expect(model.state()).toMatchObject({ text: "Hello", pending: [] });
  });

  test("for its size goes back to an empty composer", async () => {
    const { model, backend, messages, shown } = await open();
    const target = messages()[0]?.timeline.messageIdHex ?? null;
    backend.fail("sendMessageDraftWithClientToken", tooLarge);
    model.setReply(target);
    model.setText("Long");
    model.send(true);
    await pass();
    expect(model.state()).toMatchObject({ text: "Long", replyTo: target, pending: [] });
    expect(overlays(shown())).toEqual([]);
    expect(toasts.active()).toMatchObject({ title: "Message too long", message: "Shorten your message, then send again." });
  });

  test("for its size leaves what was typed since", async () => {
    const { model, backend, shown } = await open();
    backend.fail("sendMessageDraftWithClientToken", tooLarge);
    model.setText("Long");
    model.send(true);
    model.setText("Newer");
    await pass();
    expect(model.state().text).toBe("Newer");
    expect(overlays(shown()).map(text)).toEqual(["Long"]);
    expect(toasts.active()?.message).toBe("Your message was kept in the failed bubble.");
  });

  test("after MDK took it was sent", async () => {
    const { model, backend, messages, shown } = await open();
    const { sendMessageDraftWithClientToken: send } = backend.commands;
    backend.commands.sendMessageDraftWithClientToken = async (...args) => {
      await send(...args);
      return { status: "error", error: timedOut };
    };
    model.setText("Hello");
    model.send(true);
    await pass();
    expect(toasts.active()).toBeNull();
    expect(overlays(shown())).toEqual([]);
    expect(messages().at(-1)?.timeline.plaintext).toBe("Hello");
  });

  test("with an answer that was lost is neither failed nor sent again", async () => {
    const { model, backend, shown } = await open();
    backend.fail("sendMessageDraftWithClientToken", timedOut);
    model.setText("Hello");
    model.send(true);
    await pass(saveDelay);
    const [send] = model.state().pending;
    expect(send?.phase).toBe("unknown");
    expect(shown().at(-1)?.timeline.invalidationStatus).toBeNull();
    expect(model.state().text).toBe("");
    await model.retry(send?.id ?? "", () => true);
    expect(backend.calls("sendTextWithClientToken")).toEqual([]);
    // The same when nobody can say.
    backend.fail("sendMessageDraftWithClientToken", busy);
    backend.fail("localSendStatus", busy);
    model.setText("And this");
    model.send(true);
    await pass();
    expect(model.state().pending[1]?.phase).toBe("unknown");
  });

  describe("because the draft changed elsewhere", () => {
    async function conflicted() {
      const opened = await open();
      const { model, backend, scopeId, groupIdHex } = opened;
      const { revision } = await unwrap(backend.commands.selectedMessageDraft(scopeId, groupIdHex));
      await unwrap(backend.commands.saveMessageDraftInputsIfRevision(scopeId, revision, "Theirs", null, []));
      model.setText("Mine");
      model.send(true);
      await pass();
      expect(model.state()).toMatchObject({ conflicted: true, text: "" });
      expect(model.state().pending[0]).toMatchObject({ text: "Mine", phase: "failed" });
      return opened;
    }

    test("asks which one to keep", async () => {
      const { model } = await conflicted();
      await model.resolveConflict(false);
      expect(model.state()).toMatchObject({ conflicted: false, text: "Theirs" });
    });

    test("is the draft when the own one is kept", async () => {
      const { model, draft } = await conflicted();
      await model.resolveConflict(true);
      await pass(saveDelay);
      expect(model.state()).toMatchObject({ conflicted: false, text: "" });
      expect((await draft())?.content).toBe("Mine");
      model.opened();
      await pass();
      expect(model.state()).toMatchObject({ text: "Mine", pending: [] });
    });

    test("gives way to what was typed since when the own one is kept", async () => {
      const { model, draft } = await conflicted();
      model.setText("Newer");
      await model.resolveConflict(true);
      await pass(saveDelay);
      expect(model.state().text).toBe("Newer");
      expect((await draft())?.content).toBe("Newer");
    });

    test("asks again when the own one could not be saved", async () => {
      const { model, backend, draft } = await conflicted();
      backend.fail("saveMessageDraftInputsIfRevision", busy);
      await model.resolveConflict(true);
      expect(model.state().conflicted).toBe(true);
      expect(toasts.active()?.title).toBe("Draft changed");
      await model.resolveConflict(true);
      expect(model.state().conflicted).toBe(false);
      expect((await draft())?.content).toBe("Mine");
    });
  });
});

test("rows that wait have no place in a window that does not reach the end", async () => {
  const { model, backend, conversation, groupIdHex } = await open();
  backend.hold("sendMessageDraftWithClientToken");
  model.setText("Hello");
  model.send(true);
  const { window } = conversation.state();
  if (!window) throw new Error("no window");
  expect(overlays(withPending(window, model.state().pending, self, groupIdHex).messages)).toHaveLength(1);
  expect(withPending({ ...window, hasMoreAfter: true }, model.state().pending, self, groupIdHex).messages).toBe(window.messages);
});

describe("a text another feature made (#1008, sendPreparedComposerText)", () => {
  const place = "https://maps.apple.com/?ll=1,2";

  test("goes out as it is, shown at once, and leaves what is typed and its draft alone", async () => {
    const { model, backend, shown, draft } = await open("Book club");
    model.setText("Still typing");
    await model.flush();
    expect(model.sendText(place, true)).toBe(true);
    expect(overlays(shown()).map(text)).toEqual([place]);
    await pass();
    expect(backend.calls("sendTextWithClientToken").map(([, , sent]) => sent)).toEqual([place]);
    expect(model.state().text).toBe("Still typing");
    expect((await draft())?.content).toBe("Still typing");
  });

  test("is not sent where MDK does not allow it, nor when it is empty or too long", async () => {
    const { model, backend } = await open("Book club");
    expect(model.sendText(place, false)).toBe(false);
    expect(model.sendText("", true)).toBe(false);
    expect(model.sendText("x".repeat(maxMessageLength + 1), true)).toBe(false);
    await pass();
    expect(backend.calls("sendTextWithClientToken")).toEqual([]);
    expect(model.state().pending).toEqual([]);
  });
});
