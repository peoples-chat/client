// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of MDK v0.19.0: crates/marmot-app/src/runtime/attachment_storage.rs and
// crates/storage-sqlite/src/app/attachment_acquisition/storage_usage.rs.
import type {
  AttachmentBodyRemovalPage,
  AttachmentKeepMedia,
  AttachmentStorageUsage,
  ChatAttachmentUsage,
  ChatStorageCursor,
  ChatStoragePage,
  RetainedAttachmentsCursor,
  RetainedAttachmentsPage,
  RetainedAttachmentSummary,
} from "../../backend";
import { type FakeArea, type FakeContext, ok } from "../context";
import { refused, runtimeError, scopedCommands } from "../scoped";

const DAY = 24 * 60 * 60;
const KEPT_DAYS: Record<AttachmentKeepMedia, number> = { forever: Infinity, oneYear: 365, sixMonths: 183, thirtyDays: 30 };

const badLimit = (limit: number) =>
  limit < 1 || limit > 256 ? runtimeError("invalid attachment storage page limit") : undefined;
/** The largest first; what is as large goes by its id. */
const order = (a: [number, string], b: [number, string]) => b[0] - a[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
const groupOf = (text: string) => {
  const group = text.trim().toLowerCase();
  return /^([0-9a-f]{2}){1,1024}$/.test(group) ? group : undefined;
};
const badGroup = refused({ code: "InvalidHex", details: "invalid hex" });

export const storage = ((context: FakeContext) => {
  const { storage: state } = context;
  const { inScope } = scopedCommands(context);

  return {
    async attachmentStorageUsage(scopeId: string) {
      return inScope<AttachmentStorageUsage>(scopeId, false, (accountIdHex) => {
        const { attachments, usage } = state.of(accountIdHex);
        return ok({
          mediaBytes: attachments.reduce((sum, { byteCount }) => sum + byteCount, 0),
          legacyBytes: 0,
          attachmentCount: attachments.length,
          databaseBytes: 4_194_304,
          databaseFreeBytes: 0,
          migration: "notNeeded",
          migrationBytes: 0,
          cacheBytes: 0,
          draftBytes: 0,
          ...usage,
        });
      });
    },

    async attachmentStorageByChat(scopeId: string, limit: number, cursor: ChatStorageCursor | null) {
      return inScope<ChatStoragePage>(scopeId, false, (accountIdHex) => {
        const bad = badLimit(limit);
        if (bad) return bad;
        const chats = new Map<string, ChatAttachmentUsage>();
        for (const { groupIdHex, byteCount } of state.of(accountIdHex).attachments) {
          const known = chats.get(groupIdHex) ?? { groupIdHex, bytes: 0, attachmentCount: 0 };
          const { bytes, attachmentCount } = known;
          chats.set(groupIdHex, { groupIdHex, bytes: bytes + byteCount, attachmentCount: attachmentCount + 1 });
        }
        const rank = ({ bytes, groupIdHex }: ChatStorageCursor): [number, string] => [bytes, groupIdHex];
        const page = [...chats.values()]
          .sort((a, b) => order(rank(a), rank(b)))
          .filter((chat) => cursor === null || order(rank(cursor), rank(chat)) < 0)
          .slice(0, limit);
        const last = page.length === limit ? page.at(-1) : undefined;
        return ok({ chats: page, nextCursor: last ? { bytes: last.bytes, groupIdHex: last.groupIdHex } : null });
      });
    },

    async largestRetainedAttachments(
      scopeId: string,
      groupIdHex: string | null,
      limit: number,
      cursor: RetainedAttachmentsCursor | null,
    ) {
      const group = groupIdHex === null ? null : groupOf(groupIdHex);
      if (group === undefined) return badGroup;
      return inScope<RetainedAttachmentsPage>(scopeId, false, (accountIdHex) => {
        const bad = badLimit(limit);
        if (bad) return bad;
        const cursorOf = ({ byteCount, groupIdHex: id, target }: RetainedAttachmentSummary) => ({
          byteCount,
          groupIdHex: id,
          messageIdHex: target.messageIdHex,
          attachmentIndex: target.attachmentIndex,
        });
        const rank = (at: RetainedAttachmentsCursor): [number, string] => [
          at.byteCount,
          `${at.groupIdHex}/${at.messageIdHex}/${String(at.attachmentIndex).padStart(10, "0")}`,
        ];
        const page = state
          .of(accountIdHex)
          .attachments.filter((one) => group === null || one.groupIdHex === group)
          .sort((a, b) => order(rank(cursorOf(a)), rank(cursorOf(b))))
          .filter((one) => cursor === null || order(rank(cursor), rank(cursorOf(one))) < 0)
          .slice(0, limit);
        const last = page.length === limit ? page.at(-1) : undefined;
        return ok({ attachments: page, nextCursor: last ? cursorOf(last) : null });
      });
    },

    async removeChatAttachments(scopeId: string, groupIdHex: string) {
      const group = groupOf(groupIdHex);
      if (group === undefined) return badGroup;
      return inScope<number>(scopeId, true, (accountIdHex) =>
        ok(state.remove(accountIdHex, "removed", (one) => one.groupIdHex === group)),
      );
    },

    async removeAttachmentsOlderThan(scopeId: string, receivedBefore: number, groupIdHex: string | null) {
      const group = groupIdHex === null ? null : groupOf(groupIdHex);
      if (group === undefined) return badGroup;
      return inScope<number>(scopeId, true, (accountIdHex) => {
        const old = (one: RetainedAttachmentSummary) =>
          one.receivedAt < receivedBefore && (group === null || one.groupIdHex === group);
        return ok(state.remove(accountIdHex, "removed", old));
      });
    },

    async attachmentKeepMedia(scopeId: string) {
      return inScope<AttachmentKeepMedia>(scopeId, false, (accountIdHex) => ok(state.of(accountIdHex).keep));
    },

    async setAttachmentKeepMedia(scopeId: string, keep: AttachmentKeepMedia) {
      return inScope<number>(scopeId, true, (accountIdHex) => {
        state.of(accountIdHex).keep = keep;
        const oldest = Date.now() / 1000 - KEPT_DAYS[keep] * DAY;
        return ok(state.remove(accountIdHex, "cleanedBySetting", ({ receivedAt }) => receivedAt < oldest));
      });
    },

    async attachmentRemovals(scopeId: string, cursor: string | null, limit: number) {
      return inScope<AttachmentBodyRemovalPage>(scopeId, false, (accountIdHex) => {
        if (limit < 1 || limit > 256) return runtimeError("invalid attachment removal page limit");
        const { removals } = state.of(accountIdHex);
        const start = cursor === null || !/^\d+$/.test(cursor) ? null : Number(cursor);
        if (start === null || start > removals.length) {
          return ok({ removals: [], nextCursor: String(removals.length), resetRequired: true, hasMore: false });
        }
        const page = removals.slice(start, start + limit);
        const next = start + page.length;
        return ok({ removals: page, nextCursor: String(next), resetRequired: false, hasMore: next < removals.length });
      });
    },
  };
}) satisfies FakeArea;
