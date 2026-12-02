// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/ManageStorageModel.swift
// One profile's storage: every read belongs to the scope and the listing it started in, one change runs at a time, and every
// change starts every listing over.
import type {
  AttachmentKeepMedia,
  ChatAttachmentUsage,
  ChatStorageCursor,
  Commands,
  PresentedChatRow,
  RetainedAttachmentsCursor,
  RetainedAttachmentSummary,
} from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import {
  appendPage,
  attachmentId,
  emptyPages,
  hasMore,
  type Pages,
  pageLimit,
  receivedBefore,
  type StorageUsage,
  storageUsage,
} from "./rules";

/** All of the profile's attachments, or one chat's. */
export type StorageScope = "account" | { groupIdHex: string };
export const scopeKey = (scope: StorageScope) => (scope === "account" ? "account" : `chat:${scope.groupIdHex}`);

export type Operation =
  | { kind: "clearCache" }
  | { kind: "removeOlder"; scope: string }
  | { kind: "removeChat"; groupIdHex: string }
  | { kind: "removeAttachment"; id: string }
  | { kind: "keepMedia" };

export const sameOperation = (a: Operation | null, b: Operation) => a !== null && JSON.stringify(a) === JSON.stringify(b);

export type ChatPages = Pages<ChatAttachmentUsage, ChatStorageCursor>;
export type AttachmentPages = Pages<RetainedAttachmentSummary, RetainedAttachmentsCursor>;

export interface StorageState {
  usage: StorageUsage | null;
  usageFailed: boolean;
  /** Every read of the usage, failed or not, so that a repeated read can be planned again. */
  usageRevision: number;
  keep: AttachmentKeepMedia | null;
  keepFailed: boolean;
  chats: ChatPages;
  chatsFailed: boolean;
  attachments: Readonly<Record<string, AttachmentPages>>;
  attachmentsFailed: ReadonlySet<string>;
  operation: Operation | null;
  /** The last change that failed, said beside what started it. */
  failedOperation: Operation | null;
  /** Counts the times the listings started over. */
  epoch: number;
  /** The chats' rows, for their names: `null` when there is none. */
  chatRows: ReadonlyMap<string, PresentedChatRow | null>;
}

type Storage = Pick<
  Commands,
  | "attachmentStorageUsage"
  | "attachmentKeepMedia"
  | "setAttachmentKeepMedia"
  | "attachmentStorageByChat"
  | "largestRetainedAttachments"
  | "removeChatAttachments"
  | "removeAttachmentsOlderThan"
  | "clearAvatarCache"
  | "attachmentLocalAssets"
  | "controlAttachment"
  | "presentedChatListRow"
>;

const initial = (epoch: number): Omit<StorageState, "keep" | "keepFailed" | "operation" | "failedOperation" | "chatRows"> => ({
  usage: null,
  usageFailed: false,
  usageRevision: 0,
  chats: emptyPages(),
  chatsFailed: false,
  attachments: {},
  attachmentsFailed: new Set(),
  epoch,
});

export function createStorageModel(commands: Storage, scopeId: string) {
  let state: StorageState = {
    ...initial(0),
    keep: null,
    keepFailed: false,
    operation: null,
    failedOperation: null,
    chatRows: new Map(),
  };
  let closed = false;
  const loadingChats = { epoch: -1 };
  const loadingAttachments = new Map<string, number>();
  const listeners = new Set<() => void>();

  function set(change: Partial<StorageState>) {
    if (closed) return;
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener();
  }

  /** Whether an answer still belongs on screen. */
  const isCurrent = (epoch: number) => !closed && state.epoch === epoch;

  function reset() {
    set(initial(state.epoch + 1));
    loadingChats.epoch = -1;
    loadingAttachments.clear();
  }

  async function refreshUsage() {
    const { epoch } = state;
    try {
      const usage = storageUsage(await unwrap(commands.attachmentStorageUsage(scopeId)));
      if (isCurrent(epoch)) set({ usage, usageFailed: false, usageRevision: state.usageRevision + 1 });
    } catch {
      // The figures that were read stay, but not as if they were current.
      if (isCurrent(epoch)) set({ usageFailed: true, usageRevision: state.usageRevision + 1 });
    }
  }

  async function refreshKeep() {
    const { epoch } = state;
    try {
      const keep = await unwrap(commands.attachmentKeepMedia(scopeId));
      if (isCurrent(epoch)) set({ keep, keepFailed: false });
    } catch {
      // Only a change from here moves it, so the last one known stands.
      if (isCurrent(epoch)) set({ keepFailed: true });
    }
  }

  async function resolveRows(groupIds: string[]) {
    for (const groupIdHex of new Set(groupIds)) {
      if (state.chatRows.has(groupIdHex)) continue;
      try {
        const row = await unwrap(commands.presentedChatListRow(scopeId, groupIdHex));
        set({ chatRows: new Map([...state.chatRows, [groupIdHex, row]]) });
      } catch {
        // Read again on the next page; the stand-in name is shown meanwhile.
      }
    }
  }

  async function loadMoreChats() {
    const { epoch, chats } = state;
    if (closed || loadingChats.epoch === epoch || !hasMore(chats)) return;
    loadingChats.epoch = epoch;
    try {
      const page = await unwrap(commands.attachmentStorageByChat(scopeId, pageLimit, chats.cursor));
      if (!isCurrent(epoch)) return;
      await resolveRows(page.chats.map(({ groupIdHex }) => groupIdHex));
      if (!isCurrent(epoch)) return;
      const next = appendPage(state.chats, page.chats, page.nextCursor ?? null, ({ groupIdHex }) => groupIdHex);
      set({ chats: next, chatsFailed: false });
    } catch {
      if (isCurrent(epoch)) set({ chatsFailed: true });
    } finally {
      if (loadingChats.epoch === epoch) loadingChats.epoch = -1;
    }
  }

  async function loadMoreAttachments(scope: StorageScope) {
    const key = scopeKey(scope);
    const { epoch } = state;
    const pages = state.attachments[key] ?? emptyPages();
    if (closed || loadingAttachments.get(key) === epoch || !hasMore(pages)) return;
    loadingAttachments.set(key, epoch);
    const groupIdHex = scope === "account" ? null : scope.groupIdHex;
    try {
      const page = await unwrap(commands.largestRetainedAttachments(scopeId, groupIdHex, pageLimit, pages.cursor));
      if (!isCurrent(epoch)) return;
      if (scope === "account") await resolveRows(page.attachments.map((one) => one.groupIdHex));
      if (!isCurrent(epoch)) return;
      const now = state.attachments[key] ?? emptyPages();
      const next = appendPage(now, page.attachments, page.nextCursor ?? null, attachmentId);
      const failed = new Set(state.attachmentsFailed);
      failed.delete(key);
      set({ attachments: { ...state.attachments, [key]: next }, attachmentsFailed: failed });
    } catch {
      if (isCurrent(epoch)) set({ attachmentsFailed: new Set([...state.attachmentsFailed, key]) });
    } finally {
      if (loadingAttachments.get(key) === epoch) loadingAttachments.delete(key);
    }
  }

  /** Starts over: the usage, the time media is kept, and the first chats. */
  async function bind() {
    reset();
    await refreshUsage();
    await refreshKeep();
    await loadMoreChats();
  }

  /** `work` answers how many MDK removed, when it says. False when it failed. */
  async function perform(operation: Operation, work: () => Promise<number | null>): Promise<number | null | false> {
    if (closed || state.operation !== null) return false;
    set({ operation, failedOperation: null });
    let outcome: number | null | false;
    try {
      outcome = await work();
    } catch {
      outcome = false;
    }
    set({ operation: null, ...(outcome === false && { failedOperation: operation }) });
    await bind();
    return outcome;
  }

  return {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close() {
      closed = true;
    },
    bind,
    refreshUsage,
    refreshKeep,
    loadMoreChats,
    loadMoreAttachments,

    clearCache: () =>
      perform({ kind: "clearCache" }, async () => {
        await unwrap(commands.clearAvatarCache(scopeId));
        return null;
      }),

    /** Removes what came before the very moment the question named. */
    removeOlder: (cutoff: Date, scope: StorageScope) =>
      perform({ kind: "removeOlder", scope: scopeKey(scope) }, () =>
        unwrap(
          commands.removeAttachmentsOlderThan(
            scopeId,
            receivedBefore(cutoff),
            scope === "account" ? null : scope.groupIdHex,
          ),
        ),
      ),

    removeChat: (groupIdHex: string) =>
      perform({ kind: "removeChat", groupIdHex }, () => unwrap(commands.removeChatAttachments(scopeId, groupIdHex))),

    /** How many it removed; false when the change failed. What may be saved is not known then, so it is read again. */
    async setKeep(keep: AttachmentKeepMedia): Promise<number | false> {
      const outcome = await perform({ kind: "keepMedia" }, async () => {
        let saved = false;
        try {
          const removed = await unwrap(commands.setAttachmentKeepMedia(scopeId, keep));
          saved = true;
          return removed;
        } finally {
          // Before it is read again, which can fail: a failed change may have saved either.
          set({ keep: saved ? keep : null });
        }
      });
      return outcome === null ? 0 : outcome;
    },

    /** One that is no longer kept here is gone already: starting over drops its row. */
    remove: (attachment: RetainedAttachmentSummary) =>
      perform({ kind: "removeAttachment", id: attachmentId(attachment) }, async () => {
        const [asset] = await unwrap(commands.attachmentLocalAssets(scopeId, attachment.groupIdHex, [attachment.target]));
        const reference = asset?.reference ?? null;
        if (reference === null) throw new Error("stale");
        if (!(await unwrap(commands.controlAttachment(scopeId, reference, "remove")))) throw new Error("stale");
        return null;
      }),
  };
}

export type StorageModel = ReturnType<typeof createStorageModel>;
