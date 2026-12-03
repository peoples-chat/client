// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-macTests/ForwardingTests.swift (what is fetched, what is sent through
// the destination's attachment send, how unavailable files are reported before anything goes out) and the forwarding of
// whitenoise-ios/whitenoise-ios/Conversation/ConversationViewModel.swift (each chat on its own), with the fake back end.
import { afterEach, describe, expect, it } from "vitest";
import type { TimelineMessageRecord } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { createFakeBackend, type FakeBackend } from "../../../backend/fake";
import { seedChats } from "../../../backend/fake/chats";
import type { FakeEvent } from "../../../backend/fake/conversations";
import { t } from "../../../i18n";
import { ana, fakeReference, self, withMedia } from "../../media/fixtures";
import { loadDestinations, makePlan, sendPlan, tokenBook } from "./model";

const idOf = (title: string) => seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
const source = idOf("Book club");
const [weekend, neighbours] = [idOf("Weekend trip"), idOf("Neighbours")];

let backend: FakeBackend;
afterEach(() => backend.setRuntimePhase("running"));

async function start(events: FakeEvent[] = []) {
  backend = createFakeBackend();
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
  const ids = events.map((event) => backend.receiveEvent(source, event));
  const rows = await messagesOf(scopeId, source);
  return { scopeId, rows: ids.map((id) => rows.find(({ messageIdHex }) => messageIdHex === id) as TimelineMessageRecord) };
}

async function messagesOf(scopeId: string, groupIdHex: string) {
  return (await unwrap(backend.commands.timelineMessages(scopeId, { groupIdHex, limit: 200 }))).messages;
}

const text = (plaintext: string) => withMedia(ana, plaintext);
const titles = (rows: { row: { title: string } }[]) => rows.map(({ row }) => row.title);
const counter = () => {
  let made = 0;
  return () => `token-${(made += 1)}`;
};

describe("the chats offered", () => {
  it("are those of the list where the user can write, the open one too", async () => {
    const { scopeId } = await start();
    const chats = await loadDestinations(backend, scopeId);
    // Not the invitation (Choir), the archived chat (Old flat) nor the one that was left (Running group).
    expect([...titles(chats)].sort()).toEqual(["Ana", "Ben", "Book club", "Neighbours", "Weekend trip"]);
    // In the order of the list.
    const order = await unwrap(backend.commands.chatListIds(scopeId, { view: "chats", filter: [] }));
    expect(chats.map(({ row }) => row.groupIdHex)).toEqual(order.filter((id) => chats.some(({ row }) => row.groupIdHex === id)));
  });

  it("leave out a person who is blocked", async () => {
    const { scopeId } = await start();
    backend.setBlockedUsers([ana]);
    expect(titles(await loadDestinations(backend, scopeId))).not.toContain("Ana");
  });

  it("fail to load as a whole", async () => {
    const { scopeId } = await start();
    backend.fail("chatListIds", { code: "ChatPresentationNotReady" });
    await expect(loadDestinations(backend, scopeId)).rejects.toThrow();
  });
});

describe("what a forward sends", () => {
  it("is fetched first: text as it is, every attachment that can be had, downloaded if it is not kept", async () => {
    const { scopeId, rows } = await start([
      text("  Hello  "),
      withMedia(ana, "Look", fakeReference("photo.jpg", "image/jpeg", { dim: "640x480", thumbhash: "thumb" })),
      withMedia(ana, "", fakeReference("notes.pdf", "application/pdf"), fakeReference("memo.m4a", "audio/mp4")),
    ]);
    const plan = await makePlan(backend, scopeId, source, rows, t);
    expect(plan.unavailable).toEqual([]);
    expect(plan.messages.map(({ text: said }) => said)).toEqual(["Hello", "Look", ""]);
    const [, photo, files] = plan.messages;
    expect(photo?.attachments).toEqual([
      {
        target: { messageIdHex: rows[1]?.messageIdHex, sourceMessageIdHex: rows[1]?.messageIdHex, attachmentIndex: 0 },
        fileName: "photo.jpg",
        mediaType: "image/jpeg",
        dim: "640x480",
        thumbhash: "thumb",
      },
    ]);
    expect(files?.attachments.map(({ fileName }) => fileName)).toEqual(["notes.pdf", "memo.m4a"]);
    expect(backend.calls("requestExplicitAttachment")).toHaveLength(3);
  });

  it("names what cannot be had, and keeps a caption whose files are all gone", async () => {
    const { scopeId, rows } = await start([
      withMedia(ana, "  Caption  ", fakeReference("gone.jpg", "image/jpeg")),
      withMedia(ana, "", { type: "rejected", attachmentIndex: 0, rejection: { kind: "unsupportedFormat", detail: "" } }),
      withMedia(ana, "Both", fakeReference("clip.mov", "video/quicktime"), fakeReference("missing.pdf", "application/pdf")),
    ]);
    const [first, , third] = rows;
    backend.setAttachment(source, { messageIdHex: first?.messageIdHex ?? "", sourceMessageIdHex: first?.messageIdHex ?? "", attachmentIndex: 0 }, { state: "unavailable" });
    backend.setAttachment(source, { messageIdHex: third?.messageIdHex ?? "", sourceMessageIdHex: third?.messageIdHex ?? "", attachmentIndex: 1 }, { state: "unavailable" });
    const plan = await makePlan(backend, scopeId, source, rows, t);
    expect(plan.unavailable).toEqual(["gone.jpg", "Attachment", "missing.pdf"]);
    expect(plan.messages).toEqual([
      { text: "Caption", attachments: [] },
      { text: "Both", attachments: [expect.objectContaining({ fileName: "clip.mov" })] },
    ]);
  });

  it("stops when the sheet is closed", async () => {
    const { scopeId, rows } = await start([withMedia(ana, "", fakeReference("photo.jpg", "image/jpeg"))]);
    const controller = new AbortController();
    controller.abort();
    await expect(makePlan(backend, scopeId, source, rows, t, controller.signal)).rejects.toThrow();
  });
});

describe("sending a forward", () => {
  it("sends each message to each chat in order, text as text and files with their caption", async () => {
    const { scopeId, rows } = await start([text("First"), withMedia(ana, "Look", fakeReference("photo.jpg", "image/jpeg", { dim: "4x3" }))]);
    const plan = await makePlan(backend, scopeId, source, rows, t);
    const result = await sendPlan(backend, scopeId, source, plan, [weekend, neighbours], tokenBook(counter()));
    expect(result).toEqual({ succeeded: [weekend, neighbours], failed: [] });

    expect(backend.calls("sendTextWithClientToken").map(([, group, said]) => [group, said])).toEqual([
      [weekend, "First"],
      [neighbours, "First"],
    ]);
    const forwarded = backend.calls("forwardAttachments");
    expect(forwarded.map(([, from, attachments, to, caption]) => [from, attachments.length, to, caption])).toEqual([
      [source, 1, weekend, "Look"],
      [source, 1, neighbours, "Look"],
    ]);
    const there = (await messagesOf(scopeId, weekend)).slice(-2);
    expect(there.map(({ plaintext, sender }) => [plaintext, sender])).toEqual([
      ["First", self],
      ["Look", self],
    ]);
    // A new message of the user's: no quote, no name of whoever wrote it first.
    expect(there[0]?.replyToMessageIdHex).toBeNull();
    const media = there[1]?.media[0];
    expect(media?.type === "accepted" && [media.reference.fileName, media.reference.dim]).toEqual(["photo.jpg", "4x3"]);
  });

  it("sends an attachment alone without a caption", async () => {
    const { scopeId, rows } = await start([withMedia(ana, "", fakeReference("photo.jpg", "image/jpeg"))]);
    const plan = await makePlan(backend, scopeId, source, rows, t);
    await sendPlan(backend, scopeId, source, plan, [weekend], tokenBook(counter()));
    expect(backend.calls("forwardAttachments")[0]?.[4]).toBeNull();
    expect(backend.calls("sendTextWithClientToken")).toHaveLength(0);
  });

  it("goes on with the other chats when one fails, and does not send twice what went when sent again", async () => {
    const { scopeId, rows } = await start([text("One"), text("Two")]);
    const plan = await makePlan(backend, scopeId, source, rows, t);
    const tokens = tokenBook(counter());
    backend.fail("sendTextWithClientToken", { code: "Runtime", details: "PRIVATE" }, 1);
    // The first chat fails at "One", and stops there; the second has both.
    const result = await sendPlan(backend, scopeId, source, plan, [weekend, neighbours], tokens);
    expect(result).toEqual({ succeeded: [neighbours], failed: [weekend] });
    expect((await messagesOf(scopeId, neighbours)).slice(-2).map(({ plaintext }) => plaintext)).toEqual(["One", "Two"]);

    const again = await sendPlan(backend, scopeId, source, plan, [weekend], tokens);
    expect(again).toEqual({ succeeded: [weekend], failed: [] });
    const sent = (await messagesOf(scopeId, weekend)).filter(({ sender }) => sender === self).map(({ plaintext }) => plaintext);
    expect(sent.slice(-2)).toEqual(["One", "Two"]);
    expect(sent.filter((said) => said === "One")).toHaveLength(1);
  });

  it("counts a message MDK took although its call failed", async () => {
    const { scopeId, rows } = await start([text("Taken")]);
    const plan = await makePlan(backend, scopeId, source, rows, t);
    const real = backend.commands.sendTextWithClientToken;
    backend.commands.sendTextWithClientToken = async (...args) => {
      await real(...args);
      throw new Error("cut off");
    };
    expect(await sendPlan(backend, scopeId, source, plan, [weekend], tokenBook(counter()))).toEqual({ succeeded: [weekend], failed: [] });
  });

  it("fails a chat whose attachment is no longer kept", async () => {
    const { scopeId, rows } = await start([withMedia(ana, "", fakeReference("photo.jpg", "image/jpeg"))]);
    const plan = await makePlan(backend, scopeId, source, rows, t);
    const row = rows[0];
    backend.setAttachment(source, { messageIdHex: row?.messageIdHex ?? "", sourceMessageIdHex: row?.messageIdHex ?? "", attachmentIndex: 0 }, { state: "unavailable" });
    expect(await sendPlan(backend, scopeId, source, plan, [weekend], tokenBook(counter()))).toEqual({ succeeded: [], failed: [weekend] });
  });
});

describe("the tokens", () => {
  it("are one per message and chat, the same when asked again", () => {
    const tokenOf = tokenBook(counter());
    expect([tokenOf("a", 0), tokenOf("a", 1), tokenOf("b", 0), tokenOf("a", 0)]).toEqual(["token-1", "token-2", "token-3", "token-1"]);
  });
});
