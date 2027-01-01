// SPDX-License-Identifier: AGPL-3.0-only
// The space attachments take, over the fake, and what the real commands send.
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { RetainedAttachmentSummary } from "./backend";
import { unwrap } from "./call";
import { createFakeBackend, fakePeople } from "./fake";
import { createTauriBackend } from "./tauri";

const [alice, bob] = fakePeople;
if (!alice || !bob) throw new Error("the fake knows too few people");

afterEach(() => clearMocks());

const refusal = (code: string) => ({ status: "error", error: { code } });
const now = Math.floor(Date.now() / 1000);
const [first, second] = ["0a".repeat(16), "0b".repeat(16)] as const;

const attachment = (groupIdHex: string, byteCount: number, days: number): RetainedAttachmentSummary => ({
  groupIdHex,
  target: { messageIdHex: byteCount.toString(16).padStart(64, "0"), sourceMessageIdHex: "cd".repeat(32), attachmentIndex: 0 },
  byteCount,
  mediaType: "image/png",
  fileName: `${byteCount}.png`,
  receivedAt: now - days * 24 * 60 * 60,
  kind: "image",
});

async function active() {
  const backend = createFakeBackend();
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(alice?.accountIdHex ?? ""));
  backend.setRetainedAttachments([
    attachment(first, 100, 1),
    attachment(second, 300, 40),
    attachment(first, 250, 200),
    attachment(first, 50, 400),
  ]);
  return { backend, commands: backend.commands, scopeId };
}

const sizes = (page: { attachments: RetainedAttachmentSummary[] }) => page.attachments.map(({ byteCount }) => byteCount);

describe("what attachments take", () => {
  it("is summed up, by chat and by attachment, the largest first", async () => {
    const { backend, commands, scopeId } = await active();
    expect(await unwrap(commands.attachmentStorageUsage(scopeId))).toMatchObject({ mediaBytes: 700, attachmentCount: 4 });
    backend.setStorageUsage({ migration: "paused", migrationBytes: 5 });
    expect(await unwrap(commands.attachmentStorageUsage(scopeId))).toMatchObject({ migration: "paused", migrationBytes: 5 });

    const chats = await unwrap(commands.attachmentStorageByChat(scopeId, 1, null));
    expect(chats.chats).toEqual([{ groupIdHex: first, bytes: 400, attachmentCount: 3 }]);
    const more = await unwrap(commands.attachmentStorageByChat(scopeId, 1, chats.nextCursor));
    expect(more.chats).toEqual([{ groupIdHex: second, bytes: 300, attachmentCount: 1 }]);
    // A full page can have an empty one after it.
    const last = await unwrap(commands.attachmentStorageByChat(scopeId, 1, more.nextCursor));
    expect(last).toEqual({ chats: [], nextCursor: null });

    const page = await unwrap(commands.largestRetainedAttachments(scopeId, null, 3, null));
    expect(sizes(page)).toEqual([300, 250, 100]);
    const rest = await unwrap(commands.largestRetainedAttachments(scopeId, null, 3, page.nextCursor));
    expect(sizes(rest)).toEqual([50]);
    expect(rest.nextCursor).toBeNull();
    const ofOne = await unwrap(commands.largestRetainedAttachments(scopeId, first.toUpperCase(), 256, null));
    expect(sizes(ofOne)).toEqual([250, 100, 50]);
  });

  it("is not read with bad limits, ids or scopes", async () => {
    const { commands, scopeId } = await active();
    expect(await commands.attachmentStorageByChat(scopeId, 0, null)).toMatchObject(refusal("Runtime"));
    expect(await commands.largestRetainedAttachments(scopeId, null, 257, null)).toMatchObject(refusal("Runtime"));
    expect(await commands.largestRetainedAttachments(scopeId, "zz", 8, null)).toMatchObject(refusal("InvalidHex"));
    expect(await commands.removeChatAttachments(scopeId, "zz")).toMatchObject(refusal("InvalidHex"));
    expect(await commands.removeAttachmentsOlderThan(scopeId, now, "zz")).toMatchObject(refusal("InvalidHex"));
    const other = await unwrap(commands.activateAccountScope(bob.accountIdHex));
    expect(await unwrap(commands.attachmentStorageUsage(other.scopeId))).toMatchObject({ attachmentCount: 0 });
    expect(await commands.attachmentStorageUsage(scopeId)).toMatchObject(refusal("scopeClosed"));
  });
});

describe("removing", () => {
  it("takes a chat's attachments, or what is older than a time", async () => {
    const { commands, scopeId } = await active();
    const start = await unwrap(commands.attachmentRemovals(scopeId, null, 8));
    expect(start).toMatchObject({ removals: [], resetRequired: true });
    const day = now - 300 * 24 * 60 * 60;
    expect(await unwrap(commands.removeAttachmentsOlderThan(scopeId, day, second))).toBe(0);
    expect(await unwrap(commands.removeAttachmentsOlderThan(scopeId, day, null))).toBe(1);
    expect(await unwrap(commands.removeChatAttachments(scopeId, second))).toBe(1);
    expect(sizes(await unwrap(commands.largestRetainedAttachments(scopeId, null, 8, null)))).toEqual([250, 100]);

    const one = await unwrap(commands.attachmentRemovals(scopeId, start.nextCursor, 1));
    expect(one).toMatchObject({ removals: [{ groupIdHex: first, state: "removed" }], hasMore: true, resetRequired: false });
    const two = await unwrap(commands.attachmentRemovals(scopeId, one.nextCursor, 1));
    expect(two).toMatchObject({ removals: [{ groupIdHex: second }], hasMore: false });
    expect(await commands.attachmentRemovals(scopeId, null, 0)).toMatchObject(refusal("Runtime"));
  });

  it("follows how long they are kept", async () => {
    const { commands, scopeId } = await active();
    expect(await unwrap(commands.attachmentKeepMedia(scopeId))).toBe("forever");
    expect(await unwrap(commands.setAttachmentKeepMedia(scopeId, "oneYear"))).toBe(1);
    expect(await unwrap(commands.setAttachmentKeepMedia(scopeId, "sixMonths"))).toBe(1);
    expect(await unwrap(commands.setAttachmentKeepMedia(scopeId, "thirtyDays"))).toBe(1);
    expect(await unwrap(commands.setAttachmentKeepMedia(scopeId, "forever"))).toBe(0);
    expect(await unwrap(commands.attachmentKeepMedia(scopeId))).toBe("forever");
  });
});

describe("the real commands", () => {
  it("send their arguments under Rust's names", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => void calls.push([command, args]));
    const { commands } = createTauriBackend();
    await commands.attachmentStorageByChat("1", 8, { bytes: 4, groupIdHex: "ab" });
    await commands.removeAttachmentsOlderThan("1", 5, null);
    await commands.setAttachmentKeepMedia("1", "sixMonths");
    expect(calls).toEqual([
      ["attachment_storage_by_chat", { scopeId: "1", limit: 8, cursor: { bytes: 4, groupIdHex: "ab" } }],
      ["remove_attachments_older_than", { scopeId: "1", receivedBefore: 5, groupIdHex: null }],
      ["set_attachment_keep_media", { scopeId: "1", keep: "sixMonths" }],
    ]);
  });
});
