// SPDX-License-Identifier: AGPL-3.0-only
// What attachments take in the fake. Every account has its own.
import type { AttachmentBodyRemoval, AttachmentKeepMedia, AttachmentStorageUsage, RetainedAttachmentSummary } from "../backend";
import { kindOf } from "./kinds";
import type { FakeSubscriptionState } from "./subscriptions";

/** What tests do with storage. It is about the active account. */
export interface FakeStorage {
  /** The attachments that are kept. At first there are none. Their kind is told from their type and name, as the core does. */
  setRetainedAttachments(attachments: (Omit<RetainedAttachmentSummary, "kind"> & Partial<RetainedAttachmentSummary>)[]): void;
  /** Other figures than the ones that follow from the attachments. */
  setStorageUsage(usage: Partial<AttachmentStorageUsage>): void;
}

export interface FakeStorageState extends FakeStorage {
  of(accountIdHex: string): FakeStoredAccount;
  /** Removes what matches, and answers with how many. */
  remove(
    accountIdHex: string,
    state: AttachmentBodyRemoval["state"],
    matches: (attachment: RetainedAttachmentSummary) => boolean,
  ): number;
}

export interface FakeStoredAccount {
  attachments: RetainedAttachmentSummary[];
  usage: Partial<AttachmentStorageUsage>;
  keep: AttachmentKeepMedia;
  removals: AttachmentBodyRemoval[];
}

export function createFakeStorage(subscriptions: FakeSubscriptionState): FakeStorageState {
  const accounts = new Map<string, FakeStoredAccount>();

  function of(id: string): FakeStoredAccount {
    const known = accounts.get(id) ?? { attachments: [], usage: {}, keep: "forever" as const, removals: [] };
    accounts.set(id, known);
    return known;
  }

  function active(): FakeStoredAccount {
    const id = subscriptions.active()?.accountIdHex;
    if (id === undefined) throw new Error("no account is active");
    return of(id);
  }

  return {
    of,
    setRetainedAttachments(attachments) {
      active().attachments = attachments.map((one) => ({ kind: kindOf(one.mediaType, one.fileName), ...one }));
    },
    setStorageUsage(usage) {
      active().usage = usage;
    },
    remove(accountIdHex, state, matches) {
      const known = of(accountIdHex);
      const gone = known.attachments.filter(matches);
      known.attachments = known.attachments.filter((attachment) => !matches(attachment));
      known.removals.push(...gone.map(({ groupIdHex, target }) => ({ groupIdHex, ...target, state })));
      return gone.length;
    },
  };
}
