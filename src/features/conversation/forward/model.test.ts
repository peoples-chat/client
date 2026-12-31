// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-macTests/ForwardingTests.swift (what is fetched, what is sent through
// the destination's attachment send, how unavailable files are reported before anything goes out) and the forwarding of
// whitenoise-ios/whitenoise-ios/Conversation/ConversationViewModel.swift (each chat on its own), with the fake back end, which
// plans and sends as the core does (core/crates/domain/src/conversation/forward/plan_tests.rs tests the core's).
import { afterEach, describe, expect, it } from "vitest";
import type { TimelineMessageRecord } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { createFakeBackend, type FakeBackend } from "../../../backend/fake";
import { seedChats } from "../../../backend/fake/chats";
import type { FakeEvent } from "../../../backend/fake/conversations";
import { t } from "../../../i18n";
import { ana, fakeReference, self, withMedia } from "../../media/fixtures";
import { loadDestinations, makePlan, sendPlan } from "./model";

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
/** What the user sent into a chat, newest last. */
const sentInto = async (scopeId: string, groupIdHex: string) =>
  (await messagesOf(scopeId, groupIdHex)).filter(({ sender }) => sender === self);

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
    backend.fail("forwardDestinations", { code: "ChatPresentationNotReady" });
    await expect(loadDestinations(backend, scopeId)).rejects.toThrow();
  });
});

describe("what a forward sends", () => {
  it("is fetched first: every attachment that can be had, downloaded if it is not kept", async () => {
    const { scopeId, rows } = await start([
      text("  Hello  "),
      withMedia(ana, "Look", fakeReference("photo.jpg", "image/jpeg", { dim: "640x480", thumbhash: "thumb" })),
      withMedia(ana, "", fakeReference("notes.pdf", "application/pdf"), fakeReference("memo.m4a", "audio/mp4")),
    ]);
    const plan = await makePlan(backend, scopeId, source, rows, t);
    expect(plan).toMatchObject({ unavailable: [], sendable: true });
    expect(backend.calls("requestExplicitAttachment")).toHaveLength(3);
    // What the core is given of each message: what the window shows of it.
    const [, from, sources] = backend.calls("prepareForward")[0] ?? [];
    expect(from).toBe(source);
    expect(sources?.[1]).toEqual({
      messageIdHex: rows[1]?.messageIdHex,
      sourceMessageIdHex: rows[1]?.messageIdHex,
      text: "Look",
      media: [{ attachmentIndex: 0, fileName: "photo.jpg", mediaType: "image/jpeg", dim: "640x480", thumbhash: "thumb" }],
      emojiPictures: [],
    });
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
    expect(plan).toMatchObject({ unavailable: ["gone.jpg", "Attachment", "missing.pdf"], sendable: true });
    await sendPlan(backend, scopeId, plan, [weekend]);
    const there = (await sentInto(scopeId, weekend)).slice(-2);
    expect(there.map(({ plaintext, media }) => [plaintext, media.length])).toEqual([
      ["Caption", 0],
      ["Both", 1],
    ]);
  });

  it("has nothing to send when nothing can be had", async () => {
    const { scopeId, rows } = await start([withMedia(ana, "", fakeReference("gone.jpg", "image/jpeg"))]);
    const [row] = rows;
    backend.setAttachment(source, { messageIdHex: row?.messageIdHex ?? "", sourceMessageIdHex: row?.messageIdHex ?? "", attachmentIndex: 0 }, { state: "unavailable" });
    expect(await makePlan(backend, scopeId, source, rows, t)).toMatchObject({ unavailable: ["gone.jpg"], sendable: false });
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
    const result = await sendPlan(backend, scopeId, plan, [weekend, neighbours]);
    expect(result).toEqual({ succeeded: [weekend, neighbours], failed: [] });

    expect(backend.calls("sendTextWithClientToken").map(([, group, said]) => [group, said])).toEqual([
      [weekend, "First"],
      [neighbours, "First"],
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
    await sendPlan(backend, scopeId, plan, [weekend]);
    const [alone] = (await sentInto(scopeId, weekend)).slice(-1);
    expect([alone?.plaintext, alone?.media.length]).toEqual(["", 1]);
    expect(backend.calls("sendTextWithClientToken")).toHaveLength(0);
  });

  it("goes on with the other chats when one fails, and does not send twice what went when sent again", async () => {
    const { scopeId, rows } = await start([text("One"), text("Two")]);
    const plan = await makePlan(backend, scopeId, source, rows, t);
    backend.fail("sendTextWithClientToken", { code: "Runtime", details: "PRIVATE" }, 1);
    // The first chat fails at "One", and stops there; the second has both.
    const result = await sendPlan(backend, scopeId, plan, [weekend, neighbours]);
    expect(result).toEqual({ succeeded: [neighbours], failed: [weekend] });
    expect((await messagesOf(scopeId, neighbours)).slice(-2).map(({ plaintext }) => plaintext)).toEqual(["One", "Two"]);

    const again = await sendPlan(backend, scopeId, plan, [weekend]);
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
    expect(await sendPlan(backend, scopeId, plan, [weekend])).toEqual({ succeeded: [weekend], failed: [] });
  });

  it("fails a chat whose attachment is no longer kept", async () => {
    const { scopeId, rows } = await start([withMedia(ana, "", fakeReference("photo.jpg", "image/jpeg"))]);
    const plan = await makePlan(backend, scopeId, source, rows, t);
    const row = rows[0];
    backend.setAttachment(source, { messageIdHex: row?.messageIdHex ?? "", sourceMessageIdHex: row?.messageIdHex ?? "", attachmentIndex: 0 }, { state: "unavailable" });
    expect(await sendPlan(backend, scopeId, plan, [weekend])).toEqual({ succeeded: [], failed: [weekend] });
  });

  it("fails every chat when the core refuses the forward as a whole", async () => {
    const { scopeId, rows } = await start([text("Hi")]);
    const plan = await makePlan(backend, scopeId, source, rows, t);
    backend.fail("sendForward", { code: "InvalidMediaReference", details: "the forward is no longer prepared" });
    expect(await sendPlan(backend, scopeId, plan, [weekend, neighbours])).toEqual({ succeeded: [], failed: [weekend, neighbours] });
  });
});
