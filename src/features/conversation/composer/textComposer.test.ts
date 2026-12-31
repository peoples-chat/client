// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (EditSession, editSubmissionEnabled). What an edit
// saves and how is the core's (conversation/composer/text_tests.rs, api/threads_tests.rs); here is what the screen gets of it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasCode, unwrap } from "../../../backend/call";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../../backend/fake";
import { seedChats } from "../../../backend/fake/chats";
import { createConversationWindow } from "../timeline/conversationWindow";
import { createComposer } from "./model";
import { createTextComposer } from "./textComposer";

const self = fakePeople[0]?.accountIdHex ?? "";
const groupIdHex = seedChats(self).find(({ row }) => row.title === "Book club")?.row.groupIdHex ?? "";
const pass = () => vi.advanceTimersByTimeAsync(0);
let backend: FakeBackend;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-03-02T09:30:00Z") });
  backend = createFakeBackend();
});
afterEach(() => void vi.useRealTimers());

async function open() {
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
  const conversation = createConversationWindow({ backend, scopeId, groupIdHex });
  conversation.start();
  createComposer({ backend, scopeId, groupIdHex }).follow();
  await pass();
  const rows = () => conversation.state().window?.messages ?? [];
  const mine = rows().filter(({ timeline }) => timeline.mine).at(-1)?.timeline;
  const edit = async (messageIdHex: string) => {
    const model = createTextComposer({ backend, scopeId, groupIdHex, purpose: { type: "edit", messageIdHex } });
    model.follow();
    await pass();
    return model;
  };
  return { scopeId, rows, mine, edit };
}

describe("an edit", () => {
  it("opens with the message, can be saved once it changes, and saves the text without the blanks around it", async () => {
    const { mine, edit, rows } = await open();
    const model = await edit(mine?.messageIdHex ?? "");
    expect(model.state().text).toBe(mine?.plaintext);
    expect(model.outline().original).toBe(mine?.plaintext);
    expect(model.canSend()).toBe(false);
    model.setText("  Better  ");
    await pass();
    expect(model.canSend()).toBe(true);
    // The text stays until it is saved.
    const saving = model.send(false);
    expect(model.state().text).toBe("  Better  ");
    expect(await saving).toBe(true);
    expect(backend.calls("editMessage")[0]?.at(-1)).toBe("Better");
    await pass();
    expect(rows().find(({ timeline }) => timeline.messageIdHex === mine?.messageIdHex)?.timeline.plaintext).toBe("Better");
  });

  it("is refused with what MDK said, and keeps the text", async () => {
    const { mine, edit } = await open();
    const model = await edit(mine?.messageIdHex ?? "");
    model.setText("Better");
    backend.fail("editMessage", { code: "InvalidEditTarget" });
    const refused = await model.send(false).catch((error: unknown) => error);
    expect(hasCode(refused, "InvalidEditTarget")).toBe(true);
    expect(model.state().text).toBe("Better");
    expect(model.outline().sending).toBe(false);
  });

  it("of another's message has nothing to change", async () => {
    const { rows, edit } = await open();
    const theirs = rows().find(({ timeline }) => !timeline.mine)?.timeline.messageIdHex ?? "";
    const model = await edit(theirs);
    expect(model.outline().missing).toBe(true);
    model.setText("Mine now");
    expect(await model.send(false)).toBe(false);
    expect(backend.calls("editMessage")).toEqual([]);
  });

  it("goes by the token of a message that is not published yet", async () => {
    const { scopeId, edit } = await open();
    // Without the internet MDK keeps it, and publishes it later.
    backend.radio.setInternet(false);
    const sent = await unwrap(backend.commands.sendTextWithClientToken(scopeId, groupIdHex, "First", [], "token"));
    const model = await edit(sent.messageIdHex);
    model.setText("Second");
    expect(await model.send(false)).toBe(true);
    const [call] = backend.calls("editLocalMessageWithClientToken");
    expect(call?.slice(2, 5)).toEqual(["token", "Second", []]);
    expect(call?.[5]).not.toBe("token");
    expect(backend.calls("editMessage")).toEqual([]);
  });
});
