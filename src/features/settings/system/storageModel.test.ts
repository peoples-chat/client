// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios: ManageStorageModelTests. Over the fake back end.
import { describe, expect, it } from "vitest";
import type { RetainedAttachmentSummary } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { createFakeBackend, fakePeople } from "../../../backend/fake";
import { seedChats } from "../../../backend/fake/chats";
import { createStorageModel } from "./storageModel";

const [alice] = fakePeople;
if (!alice) throw new Error("the fake knows too few people");
const now = Math.floor(Date.now() / 1000);
const chats = seedChats(alice.accountIdHex).map(({ row }) => row.groupIdHex);

const attachment = (groupIdHex: string, byteCount: number, days = 0): RetainedAttachmentSummary => ({
  groupIdHex,
  target: { messageIdHex: byteCount.toString(16).padStart(64, "0"), sourceMessageIdHex: "cd".repeat(32), attachmentIndex: 0 },
  byteCount,
  mediaType: "image/png",
  fileName: `${byteCount}.png`,
  receivedAt: now - days * 24 * 60 * 60,
  kind: "image",
});

async function opened(attachments: RetainedAttachmentSummary[] = []) {
  const backend = createFakeBackend();
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(alice?.accountIdHex ?? ""));
  backend.setRetainedAttachments(attachments);
  const model = createStorageModel(backend.commands, scopeId);
  return { backend, model, scopeId };
}

describe("reading", () => {
  it("reads the usage, the time media is kept and the first chats, with their names", async () => {
    const { model } = await opened([attachment(chats[0] ?? "", 300), attachment(chats[1] ?? "", 500, 2)]);
    await model.bind();
    const state = model.state();
    expect(state.usage).toMatchObject({ attachmentBytes: 800, attachmentCount: 2 });
    expect(state.keep).toBe("forever");
    expect(state.chats.items.map(({ groupIdHex }) => groupIdHex)).toEqual([chats[1], chats[0]]);
    expect(state.chats.cursor).toBeNull();
    expect(state.chatRows.get(chats[0] ?? "")?.row.groupIdHex).toBe(chats[0]);
  });

  it("reads 50 at a time, and asks again with the cursor it was given", async () => {
    const group = chats[0] ?? "";
    const { backend, model } = await opened(Array.from({ length: 60 }, (_, index) => attachment(group, index + 1)));
    await model.bind();
    await model.loadMoreAttachments("account");
    expect(model.state().attachments.account?.items).toHaveLength(50);
    await model.loadMoreAttachments("account");
    await model.loadMoreAttachments("account");
    const pages = model.state().attachments.account;
    expect(pages?.items).toHaveLength(60);
    expect(pages?.items[0]?.byteCount).toBe(60);
    expect(pages?.cursor).toBeNull();
    const asked = backend.calls("largestRetainedAttachments");
    expect(asked).toHaveLength(2);
    expect(asked[1]?.[2]).toBe(50);
    expect(asked[1]?.[3]).toMatchObject({ byteCount: 11 });
  });

  it("keeps figures that were read when a read again fails, and says so", async () => {
    const { backend, model } = await opened([attachment(chats[0] ?? "", 300)]);
    await model.bind();
    backend.fail("attachmentStorageUsage", { code: "RuntimeBusy" } as never);
    await model.refreshUsage();
    expect(model.state().usage?.attachmentBytes).toBe(300);
    expect(model.state().usageFailed).toBe(true);
  });

  it("drops what a read answers after the listing started over", async () => {
    const { backend, model } = await opened([attachment(chats[0] ?? "", 300)]);
    const gate = backend.hold("attachmentStorageByChat");
    const first = model.bind();
    await Promise.resolve();
    backend.setRetainedAttachments([attachment(chats[1] ?? "", 900)]);
    const second = model.bind();
    gate.release();
    await Promise.all([first, second]);
    expect(model.state().chats.items.map(({ groupIdHex }) => groupIdHex)).toEqual([chats[1]]);
  });

  it("forgets the chats' failure once a page comes", async () => {
    const { backend, model } = await opened([attachment(chats[0] ?? "", 300)]);
    backend.fail("attachmentStorageByChat", { code: "RuntimeBusy" } as never);
    await model.bind();
    expect(model.state().chatsFailed).toBe(true);
    await model.loadMoreChats();
    expect(model.state().chatsFailed).toBe(false);
    expect(model.state().chats.items).toHaveLength(1);
  });
});

describe("changing", () => {
  it("runs one change at a time, and starts over after it", async () => {
    const { backend, model } = await opened([attachment(chats[0] ?? "", 300, 40), attachment(chats[1] ?? "", 200, 1)]);
    await model.bind();
    const gate = backend.hold("removeChatAttachments");
    const removing = model.removeChat(chats[0] ?? "");
    expect(model.state().operation).toEqual({ kind: "removeChat", groupIdHex: chats[0] });
    expect(await model.clearCache()).toBe(false);
    gate.release();
    expect(await removing).toBe(1);
    expect(model.state().operation).toBeNull();
    expect(model.state().chats.items.map(({ groupIdHex }) => groupIdHex)).toEqual([chats[1]]);
    expect(backend.calls("clearAvatarCache")).toEqual([]);
  });

  it("removes what came before the moment asked, of one chat or all", async () => {
    const { backend, model, scopeId } = await opened([
      attachment(chats[0] ?? "", 300, 40),
      attachment(chats[1] ?? "", 200, 40),
      attachment(chats[0] ?? "", 100, 1),
    ]);
    await model.bind();
    const cutoff = new Date((now - 10 * 24 * 60 * 60) * 1000);
    expect(await model.removeOlder(cutoff, { groupIdHex: chats[0] ?? "" })).toBe(1);
    expect(backend.calls("removeAttachmentsOlderThan")).toEqual([[scopeId, now - 10 * 24 * 60 * 60, chats[0]]]);
    expect(model.state().usage?.attachmentCount).toBe(2);
    expect(await model.removeOlder(cutoff, "account")).toBe(1);
    expect(model.state().usage?.attachmentCount).toBe(1);
  });

  it("says beside the control which change failed", async () => {
    const { backend, model } = await opened([attachment(chats[0] ?? "", 300)]);
    await model.bind();
    backend.fail("clearAvatarCache", { code: "RuntimeBusy" } as never);
    expect(await model.clearCache()).toBe(false);
    expect(model.state().failedOperation).toEqual({ kind: "clearCache" });
    await model.clearCache();
    expect(model.state().failedOperation).toBeNull();
  });

  it("knows the time media is kept after a change, and not after a failed one until it is read again", async () => {
    const { backend, model } = await opened([attachment(chats[0] ?? "", 300, 40), attachment(chats[0] ?? "", 200, 1)]);
    await model.bind();
    expect(await model.setKeep("thirtyDays")).toBe(1);
    expect(model.state().keep).toBe("thirtyDays");

    backend.fail("setAttachmentKeepMedia", { code: "RuntimeBusy" } as never);
    backend.fail("attachmentKeepMedia", { code: "RuntimeBusy" } as never);
    expect(await model.setKeep("forever")).toBe(false);
    expect(model.state().keep).toBeNull();
    expect(model.state().keepFailed).toBe(true);
    expect(model.state().failedOperation).toEqual({ kind: "keepMedia" });
    await model.refreshKeep();
    expect(model.state().keep).toBe("thirtyDays");
  });

  it("removes one attachment through its own reference, and fails for one no longer kept", async () => {
    const reference = "1:ab:cd";
    const backend = createFakeBackend({
      attachmentLocalAssets: async () => ({ status: "ok", data: [{ reference, byteCount: 300 }] }),
      controlAttachment: async () => ({ status: "ok", data: true }),
    });
    const { scopeId } = await unwrap(backend.commands.activateAccountScope(alice?.accountIdHex ?? ""));
    const one = attachment(chats[0] ?? "", 300);
    backend.setRetainedAttachments([one]);
    const model = createStorageModel(backend.commands, scopeId);
    await model.bind();
    expect(await model.remove(one)).toBeNull();
    expect(backend.calls("attachmentLocalAssets")).toEqual([[scopeId, one.groupIdHex, [one.target]]]);
    expect(backend.calls("controlAttachment")).toEqual([[scopeId, reference, "remove"]]);

    backend.commands.attachmentLocalAssets = async () => ({ status: "ok", data: [{ reference: null, byteCount: 0 }] });
    expect(await model.remove(one)).toBe(false);
    expect(model.state().failedOperation).toMatchObject({ kind: "removeAttachment" });
  });

  it("does nothing once closed", async () => {
    const { backend, model } = await opened([attachment(chats[0] ?? "", 300)]);
    model.close();
    expect(await model.clearCache()).toBe(false);
    expect(backend.calls("clearAvatarCache")).toEqual([]);
  });
});
