// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/MessageHideStore.swift
// Messages the user deleted for themselves: kept on this device, for each account and conversation, and never published.
import { deviceStorage } from "../../../app/session";

export const hiddenKey = "messages.hiddenMessageIdsByConversation";

type Storage = Pick<ReturnType<typeof deviceStorage>, "getItem" | "setItem">;

const messageId = (raw: string) => {
  const id = raw.trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(id) ? id : null;
};

const accountPrefix = (accountIdHex: string) => {
  const account = accountIdHex.trim();
  return account === "" ? null : `${account.length}:${account}:`;
};

export function conversationKey(accountIdHex: string, groupIdHex: string): string | null {
  const prefix = accountPrefix(accountIdHex);
  const group = groupIdHex.trim().toLowerCase();
  return prefix !== null && /^([0-9a-f]{2})+$/.test(group) ? prefix + group : null;
}

function read(storage: Storage): Map<string, string[]> {
  let stored: unknown;
  try {
    stored = JSON.parse(storage.getItem(hiddenKey) ?? "{}");
  } catch {
    return new Map();
  }
  if (typeof stored !== "object" || stored === null) return new Map();
  return new Map(
    Object.entries(stored).flatMap(([key, ids]) => {
      const valid = Array.isArray(ids) ? ids.flatMap((id) => (typeof id === "string" ? (messageId(id) ?? []) : [])) : [];
      return valid.length > 0 ? [[key, valid] as const] : [];
    }),
  );
}

const write = (storage: Storage, entries: Map<string, string[]>) =>
  storage.setItem(hiddenKey, JSON.stringify(Object.fromEntries(entries)));

export function hiddenMessages(accountIdHex: string, groupIdHex: string, storage: Storage = deviceStorage()): ReadonlySet<string> {
  const key = conversationKey(accountIdHex, groupIdHex);
  return new Set(key === null ? [] : read(storage).get(key));
}

/** Answers all that are hidden in the conversation. Without this one it could not be stored. */
export function hideMessage(
  accountIdHex: string,
  groupIdHex: string,
  messageIdHex: string,
  storage: Storage = deviceStorage(),
): ReadonlySet<string> {
  const key = conversationKey(accountIdHex, groupIdHex);
  const id = messageId(messageIdHex);
  if (key === null || id === null) return new Set();
  const entries = read(storage);
  entries.set(key, [...new Set([...(entries.get(key) ?? []), id])].sort());
  write(storage, entries);
  return hiddenMessages(accountIdHex, groupIdHex, storage);
}

/** Only when the account is wiped. Signing out keeps them for when it is signed in again. */
export function forgetHiddenMessages(accountIdHex: string, storage: Storage = deviceStorage()) {
  const prefix = accountPrefix(accountIdHex);
  if (prefix === null) return;
  const entries = read(storage);
  const kept = new Map([...entries].filter(([key]) => !key.startsWith(prefix)));
  if (kept.size < entries.size) write(storage, kept);
}
