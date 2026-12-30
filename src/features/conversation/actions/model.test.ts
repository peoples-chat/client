// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise, in whitenoise-ios/whitenoise-iosTests/: MessageDeletionTests.swift and ReactionPruneTests.swift (what
// is checked)
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandError } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { createFakeBackend, fakePeople } from "../../../backend/fake";
import { seedChats } from "../../../backend/fake/chats";
import { toasts } from "../../../ui";
import { plainMessageBody } from "../messages/plainBody";
import { createConversationWindow } from "../timeline/conversationWindow";
import { createActionModel, withActions } from "./model";
import { quickReactions } from "./quickReactions";

const self = fakePeople[0]?.accountIdHex ?? "";
const pass = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => void vi.useFakeTimers({ now: new Date("2026-03-02T09:30:00Z") }));
afterEach(() => {
  toasts.dismiss();
  localStorage.clear();
  vi.useRealTimers();
});

async function open({ title = "Book club", group = true, canSend = true } = {}) {
  const backend = createFakeBackend();
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
  const groupIdHex = seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
  const conversation = createConversationWindow({ backend, scopeId, groupIdHex });
  conversation.start();
  const window = () => conversation.state().window;
  const create = () =>
    createActionModel({
      backend,
      scopeId,
      groupIdHex,
      ownAccountIdHex: self,
      window,
      viewer: () => ({
        ownAccountIdHex: self,
        group,
        isAdmin: window()?.header.capabilities.isSelfAdmin ?? false,
        canSend,
      }),
    });
  const model = create();
  conversation.subscribe(() => model.observe(window()?.messages ?? []));
  await pass();
  const shown = (id: string) => {
    const now = window();
    return now ? withActions(now, model.state(), self).messages.find(({ timeline }) => timeline.messageIdHex === id) : undefined;
  };
  const idOf = (direction: string) =>
    window()?.messages.filter(({ timeline }) => timeline.direction === direction).at(-1)?.timeline.messageIdHex ?? "";
  const emojis = (id: string) => shown(id)?.references.reactions.items.filter((item) => item.viewerReacted).map(({ emoji }) => emoji);
  return { backend, scopeId, groupIdHex, window, model, create, shown, mine: idOf("sent"), theirs: idOf("received"), emojis };
}

const busy: CommandError = { code: "AccountWorkerBusy" };

describe("deleting for oneself", () => {
  it("hides the message at once, publishes nothing, and the core keeps it hidden", async () => {
    const { backend, model, create, shown, window, theirs, groupIdHex } = await open();
    const hiding = model.deleteForMe(theirs);
    expect(shown(theirs)).toBeUndefined();
    expect(await hiding).toBe(true);
    expect(backend.calls("deleteMessage")).toEqual([]);
    expect(backend.calls("hideMessage").map(([, group, id]) => [group, id])).toEqual([[groupIdHex, theirs]]);
    // The core's window leaves it out from then on (conversation/withheld.rs), for a model made later too.
    await pass();
    expect(window()?.messages.some(({ timeline }) => timeline.messageIdHex === theirs)).toBe(false);
    expect(create().state().hidden.size).toBe(0);
    expect(await model.deleteForMe(theirs)).toBe(false);
  });

  it("says so when it cannot be kept, and shows the message again", async () => {
    const { backend, model, shown, theirs } = await open();
    backend.fail("hideMessage", busy);
    expect(await model.deleteForMe(theirs)).toBe(false);
    expect(shown(theirs)).toBeDefined();
    expect(toasts.active()?.title).toBe("Couldn't delete message");
  });
});

describe("deleting for everyone", () => {
  it("shows at once, and once only", async () => {
    const { backend, model, shown, mine } = await open();
    const gate = backend.hold("deleteMessage");
    const first = model.deleteForEveryone(mine);
    expect(shown(mine)?.timeline.deleted).toBe(true);
    expect(await model.deleteForEveryone(mine)).toBe(false);
    gate.release();
    expect(await first).toBe(true);
    await pass();
    expect(backend.calls("deleteMessage")).toHaveLength(1);
    expect(model.state().deleting.size).toBe(0);
    expect(shown(mine)?.timeline).toMatchObject({ deleted: true, deletionSource: "author" });
  });

  it("is taken back when it fails, and can be tried again", async () => {
    const { backend, model, shown, mine } = await open();
    backend.fail("deleteMessage", busy);
    expect(await model.deleteForEveryone(mine)).toBe(false);
    expect(shown(mine)?.timeline.deleted).toBe(false);
    expect(toasts.active()).toMatchObject({ style: "error", title: "Couldn't delete message" });
    expect(await model.deleteForEveryone(mine)).toBe(true);
  });

  it("goes by MDK's row: others' messages only as an admin of a group", async () => {
    const member = await open();
    expect(await member.model.deleteForEveryone(member.theirs)).toBe(false);
    const direct = await open({ title: "Ana", group: false });
    expect(await direct.model.deleteForEveryone(direct.theirs)).toBe(false);
    expect([...member.backend.calls("deleteMessage"), ...direct.backend.calls("deleteMessage")]).toEqual([]);
    const admin = await open({ title: "Neighbours" });
    expect(await admin.model.deleteForEveryone(admin.theirs)).toBe(true);
    await pass();
    expect(admin.shown(admin.theirs)?.timeline.deletionSource).toBe("admin");
  });
});

describe("deleting a message that is not loaded (the media viewer's)", () => {
  async function unloaded() {
    const backend = createFakeBackend();
    const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
    const groupIdHex = seedChats(self).find(({ row }) => row.title === "Book club")?.row.groupIdHex ?? "";
    const rows = (await unwrap(backend.commands.timelineMessages(scopeId, { groupIdHex, limit: 200 }))).messages;
    const model = createActionModel({
      backend,
      scopeId,
      groupIdHex,
      ownAccountIdHex: self,
      // None of the messages is loaded.
      window: () => null,
      viewer: () => ({ ownAccountIdHex: self, group: true, isAdmin: false, canSend: true }),
    });
    const of = (direction: string) => rows.filter((row) => row.direction === direction).at(-1);
    return { backend, groupIdHex, model, mine: of("sent"), theirs: of("received") };
  }

  it("goes by the row that was looked up, and by nothing without one", async () => {
    const { backend, groupIdHex, model, mine, theirs } = await unloaded();
    if (!mine || !theirs) throw new Error("the seed has messages both ways");
    expect(await model.deleteForEveryone(mine.messageIdHex)).toBe(false);
    // Another message's row is not this one's.
    expect(await model.deleteForEveryone(mine.messageIdHex, theirs)).toBe(false);
    expect(backend.calls("deleteMessage")).toEqual([]);
    expect(await model.deleteForEveryone(mine.messageIdHex, mine)).toBe(true);
    expect(backend.calls("deleteMessage")).toHaveLength(1);

    expect(await model.deleteForMe(theirs.messageIdHex)).toBe(false);
    expect(await model.deleteForMe(theirs.messageIdHex, theirs)).toBe(true);
    expect(backend.calls("hideMessage").map(([, group, id]) => [group, id])).toEqual([[groupIdHex, theirs.messageIdHex]]);
  });
});

describe("editing", () => {
  it("shows at once, and as MDK has it then", async () => {
    const { backend, model, shown, mine } = await open();
    const gate = backend.hold("editMessage");
    const edit = model.edit(mine, "  Better  ", plainMessageBody("Better"));
    expect(shown(mine)?.timeline).toMatchObject({ plaintext: "Better", edit: { editCount: 0 } });
    gate.release();
    expect(await edit).toBe(true);
    await pass();
    expect(model.state().edits.size).toBe(0);
    expect(shown(mine)?.timeline).toMatchObject({ plaintext: "Better", edit: { editCount: 1 } });
    expect(backend.calls("editMessage")[0]?.at(-1)).toBe("Better");
  });

  it("is taken back when it fails", async () => {
    const { backend, model, shown, mine } = await open();
    const before = shown(mine)?.timeline.plaintext;
    backend.fail("editMessage", { code: "InvalidEditTarget" });
    expect(await model.edit(mine, "Better", plainMessageBody("Better"))).toBe(false);
    expect(shown(mine)?.timeline.plaintext).toBe(before);
    expect(toasts.active()?.title).toBe("Send failed");
  });

  it("changes nothing when the text is the same, blank, too long or another's", async () => {
    const { backend, model, shown, mine, theirs } = await open();
    const text = shown(mine)?.timeline.plaintext ?? "";
    expect(await model.edit(mine, text, plainMessageBody(text))).toBe(true);
    for (const wrong of [" ", "x".repeat(8001)]) expect(await model.edit(mine, wrong, plainMessageBody(wrong))).toBe(false);
    expect(await model.edit(theirs, "Mine now", plainMessageBody(""))).toBe(false);
    expect(backend.calls("editMessage")).toEqual([]);
  });

  it("is refused, silently, once the message is deleted for everyone", async () => {
    const { backend, model, mine } = await open();
    const gate = backend.hold("deleteMessage");
    const deletion = model.deleteForEveryone(mine);
    expect(await model.edit(mine, "Better", plainMessageBody("Better"))).toBe(false);
    gate.release();
    await deletion;
    await pass();
    expect(await model.edit(mine, "Better", plainMessageBody("Better"))).toBe(false);
    expect(backend.calls("editMessage")).toEqual([]);
    expect(toasts.active()).toBeFalsy();
  });

  it("is saved when the message was hidden meanwhile", async () => {
    const { backend, model, mine } = await open();
    const hiding = model.deleteForMe(mine);
    expect(await model.edit(mine, "Better", plainMessageBody("Better"))).toBe(true);
    expect(await hiding).toBe(true);
    expect(backend.calls("editMessage")).toHaveLength(1);
  });

  it("goes by the token of a message that is not published yet", async () => {
    const { backend, scopeId, groupIdHex, model, shown } = await open();
    // Its row comes before it is published.
    const sent = await unwrap(backend.commands.sendTextWithClientToken(scopeId, groupIdHex, "First", [], "token"));
    await pass();
    const row = shown(sent.messageIdHex)?.timeline;
    expect(row).toBeDefined();
    // The core says so of a row without its source.
    if (row) Object.assign(row, { sourceMessageIdHex: null, delivery: "sending" });
    expect(await model.edit(sent.messageIdHex, "Second", plainMessageBody("Second"))).toBe(true);
    const [call] = backend.calls("editLocalMessageWithClientToken");
    expect(call?.slice(2, 5)).toEqual(["token", "Second", []]);
    expect(call?.[5]).not.toBe("token");
    expect(backend.calls("editMessage")).toEqual([]);
  });
});

describe("reacting", () => {
  it("shows at once, is remembered, and is taken back by the same press", async () => {
    const { backend, model, theirs, emojis } = await open({ title: "Neighbours" });
    const gate = backend.hold("reactToMessage");
    const react = model.toggleReaction(theirs, "🔥");
    expect(emojis(theirs)).toEqual(["🔥"]);
    gate.release();
    expect(await react).toBe("done");
    await pass();
    expect(model.state().reactions.size).toBe(0);
    expect(emojis(theirs)).toEqual(["🔥"]);
    expect(quickReactions()[0]).toBe("🔥");
    expect(await model.toggleReaction(theirs, "🔥")).toBe("done");
    await pass();
    expect(emojis(theirs)).toEqual([]);
  });

  it("is taken back when it fails", async () => {
    const { backend, model, theirs, emojis } = await open({ title: "Neighbours" });
    backend.fail("reactToMessage", busy);
    expect(await model.toggleReaction(theirs, "🔥")).toBe("refused");
    expect(emojis(theirs)).toEqual([]);
    expect(toasts.active()?.title).toBe("Reaction failed");
    await model.toggleReaction(theirs, "👍");
    await pass();
    backend.fail("unreactFromMessage", busy);
    expect(await model.toggleReaction(theirs, "👍")).toBe("refused");
    expect(emojis(theirs)).toEqual(["👍"]);
  });

  it("shows the details instead of taking several back", async () => {
    const { backend, model, theirs, emojis } = await open({ title: "Neighbours" });
    await model.toggleReaction(theirs, "🔥");
    await model.toggleReaction(theirs, "👍");
    await pass();
    expect(await model.toggleReaction(theirs, "👍")).toBe("details");
    expect(backend.calls("unreactFromMessage")).toEqual([]);
    expect(await model.removeOwnReactions(theirs)).toBe(true);
    await pass();
    expect(emojis(theirs)).toEqual([]);
  });

  it("lets additions overlap, and nothing with taking back", async () => {
    const { backend, model, theirs, emojis } = await open({ title: "Neighbours" });
    const gate = backend.hold("reactToMessage");
    const both = [model.toggleReaction(theirs, "🔥"), model.toggleReaction(theirs, "👍")];
    expect(emojis(theirs)).toEqual(["🔥", "👍"]);
    expect(await model.removeOwnReactions(theirs)).toBe(false);
    gate.release();
    expect(await Promise.all(both)).toEqual(["done", "done"]);
    await pass();
    const removing = backend.hold("unreactFromMessage");
    const remove = model.removeOwnReactions(theirs);
    expect(await model.toggleReaction(theirs, "🎉")).toBe("refused");
    removing.release();
    expect(await remove).toBe(true);
  });

  it("a failed one leaves another that came meanwhile", async () => {
    const { backend, model, theirs, emojis } = await open({ title: "Neighbours" });
    backend.fail("reactToMessage", busy);
    const first = model.toggleReaction(theirs, "🔥");
    const second = model.toggleReaction(theirs, "👍");
    expect([await first, await second]).toEqual(["refused", "done"]);
    await pass();
    expect(emojis(theirs)).toEqual(["👍"]);
  });

  it("that is not there any more needs not be taken back", async () => {
    const { backend, model, theirs, emojis } = await open({ title: "Neighbours" });
    await model.toggleReaction(theirs, "🔥");
    await pass();
    backend.fail("unreactFromMessage", { code: "ReactionNotFound" });
    backend.commands.messageReactions = async () => ({ status: "ok", data: [] });
    expect(await model.removeOwnReactions(theirs)).toBe(true);
    expect(emojis(theirs)).toEqual([]);
    expect(toasts.active()).toBeNull();
  });

  it("is not possible where nothing can be sent", async () => {
    const { backend, model, theirs } = await open({ canSend: false });
    expect(await model.toggleReaction(theirs, "🔥")).toBe("refused");
    expect(backend.calls("reactToMessage")).toEqual([]);
  });
});

it("a window nothing was done to is the same one", async () => {
  const { model, backend, scopeId, groupIdHex } = await open();
  const conversation = createConversationWindow({ backend, scopeId, groupIdHex });
  conversation.start();
  await pass();
  const { window } = conversation.state();
  if (!window) throw new Error("no window");
  expect(withActions(window, model.state(), self)).toBe(window);
});
