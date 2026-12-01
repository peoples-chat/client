// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/ContactNicknameStore.swift, whitenoise-ios/whitenoise-ios/Core/
// AppState+Profiles.swift (contactNicknameOwner) and whitenoise-mac/whitenoise-mac/Core/WorkspaceState+ContactNicknames.swift
// Names an account gives to others. Only on this device, and never published.
import { useLayoutEffect, useSyncExternalStore } from "react";
import { useSession } from "../../app/context";
import { deviceStorage } from "../../app/session";
import { personName } from "../chats/text";

export const nicknamesKey = "contacts.nicknamesByContactKey";

const part = (raw: string) => {
  const id = raw.trim().toLowerCase();
  return id === "" || id.includes(":") ? null : id;
};

/** `null` for what names nobody. A separator inside would make one pair look like another. */
export function nicknameKey(owner: string, contact: string): string | null {
  const [ownerPart, contactPart] = [part(owner), part(contact)];
  return ownerPart === null || contactPart === null ? null : `${ownerPart}:${contactPart}`;
}

/** Whose nicknames count for a contact: the active account's, but none for one of this device's own accounts. */
export function nicknameOwner(active: string | null, local: readonly string[], contact: string): string | null {
  const id = contact.trim().toLowerCase();
  if (!active || id === "") return null;
  return local.some((own) => own.toLowerCase() === id) ? null : active;
}

const storage = deviceStorage();
const listeners = new Set<() => void>();
let version = 0;
let current: { active: string | null; local: readonly string[] } = { active: null, local: [] };
let read: { raw: string | null; names: Readonly<Record<string, unknown>> } = { raw: null, names: {} };

function notify() {
  version += 1;
  for (const listener of [...listeners]) listener();
}

/** What is stored; it is only parsed again when it is another text. */
function stored(): Readonly<Record<string, unknown>> {
  const raw = storage.getItem(nicknamesKey);
  if (raw !== read.raw) {
    let names: unknown = null;
    try {
      names = JSON.parse(raw ?? "{}");
    } catch {
      // Nothing that could be read is no nicknames.
    }
    read = { raw, names: typeof names === "object" && names !== null ? { ...names } : {} };
  }
  return read.names;
}

function write(names: Record<string, unknown>) {
  if (Object.keys(names).length === 0) storage.removeItem(nicknamesKey);
  else storage.setItem(nicknamesKey, JSON.stringify(names));
  notify();
}

/** Made safe again: what is stored could have been changed. */
export function storedNickname(owner: string, contact: string): string | null {
  const key = nicknameKey(owner, contact);
  const name = key === null ? null : stored()[key];
  return typeof name === "string" ? personName(name) : null;
}

/** Nothing that is left of a name removes the nickname. */
export function storeNickname(raw: string, owner: string, contact: string) {
  const key = nicknameKey(owner, contact);
  if (key === null) return;
  const { [key]: _, ...names } = stored();
  const name = personName(raw);
  write(name === null ? names : { ...names, [key]: name });
}

/** The account is gone, and its names for others with it. */
export function clearNicknames(owner: string) {
  const id = part(owner);
  if (id === null) return;
  const names = Object.entries(stored());
  const left = names.filter(([key]) => !key.startsWith(`${id}:`));
  if (left.length < names.length) write(Object.fromEntries(left));
}

/** The active account, and all of this device. */
export function setNicknameAccounts(active: string | null, local: readonly string[]) {
  if (active === current.active && local.join() === current.local.join()) return;
  current = { active, local };
  notify();
}

/** Whose nickname for the contact would be set now; `null`: it can have none. */
export const currentNicknameOwner = (contact: string) => nicknameOwner(current.active, current.local, contact);

/** What the active account calls somebody. It goes before every published name. */
export function nicknameOf(contact: string | null | undefined): string | null {
  if (!contact) return null;
  const owner = currentNicknameOwner(contact);
  return owner === null ? null : storedNickname(owner, contact);
}

/** For the active account. */
export function setNickname(raw: string, contact: string) {
  const owner = currentNicknameOwner(contact);
  if (owner !== null) storeNickname(raw, owner, contact);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Draws the component again when a nickname changes. The number is another one then, for what is kept between drawings. */
export const useNicknames = (): number => useSyncExternalStore(subscribe, () => version);

/** Once, at the root: says whose nicknames they are, and draws everything again when one changes. */
export function useNicknameAccounts() {
  const { accounts, activeAccountRef } = useSession();
  const active = accounts.find(({ accountRef }) => accountRef === activeAccountRef)?.accountIdHex ?? null;
  const local = accounts.map(({ accountIdHex }) => accountIdHex).join();
  useLayoutEffect(() => setNicknameAccounts(active, local === "" ? [] : local.split(",")), [active, local]);
  useNicknames();
}
