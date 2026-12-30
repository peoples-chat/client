// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/ContactNicknameStore.swift, whitenoise-ios/whitenoise-ios/Core/
// AppState+Profiles.swift (contactNicknameOwner) and whitenoise-mac/whitenoise-mac/Core/WorkspaceState+ContactNicknames.swift
// Names an account gives to others. Only on this device, and never published. The core keeps them
// (core/crates/domain/src/chats/people/nicknames.rs) and removes them with their account; this is the page's copy.
import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { useSession } from "../../app/context";
import type { Commands } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { handedOver } from "../../backend/deviceSettings";

type Source = Pick<Commands, "nicknames" | "setNickname" | "importWebStorage">;
/** By the account that gave the names, then by whom it named: both ids in lowercase. */
type Book = Awaited<ReturnType<Commands["nicknames"]>>;

const part = (raw: string) => raw.trim().toLowerCase();

/** Whose nicknames count for a contact: the active account's, but none for one of this device's own accounts. */
export function nicknameOwner(active: string | null, local: readonly string[], contact: string): string | null {
  const id = part(contact);
  if (!active || id === "") return null;
  return local.some((own) => own.toLowerCase() === id) ? null : active;
}

const listeners = new Set<() => void>();
let version = 0;
let current: { active: string | null; local: readonly string[] } = { active: null, local: [] };
/** The page's copy of what the core keeps, which every screen reads at once. */
let book: Book = {};
let source: Source | null = null;
/** How many times the core was asked: an answer to an earlier question is older than what is shown. */
let asked = 0;

function notify() {
  version += 1;
  for (const listener of [...listeners]) listener();
}

function show(names: Book) {
  book = names;
  notify();
}

/**
 * Reads the names from this back end, which then is the one a new name goes to. What 0.1.16 kept in the web view is
 * handed over first. A back end that does not answer leaves the page with what it has.
 */
export async function followNicknames(commands: Source): Promise<void> {
  if (source !== commands) book = {};
  source = commands;
  asked += 1;
  const mine = asked;
  try {
    await handedOver(commands);
    const names = await commands.nicknames();
    if (mine === asked && source === commands) show(names);
  } catch {
    // Nothing to tell: a person is shown under their own name.
  }
}

/** What an account of this device calls somebody, as the core keeps it: made safe there. */
export function storedNickname(owner: string, contact: string): string | null {
  return book[part(owner)]?.[part(contact)] ?? null;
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

/**
 * For the active account. Nothing that is left of a name removes the nickname. Shown when the core has it; false when
 * the core did not keep it.
 */
export async function setNickname(raw: string, contact: string): Promise<boolean> {
  const owner = currentNicknameOwner(contact);
  if (owner === null || source === null) return false;
  const commands = source;
  asked += 1;
  const mine = asked;
  const answered = await commands.setNickname(owner, contact, raw).catch(() => null);
  if (answered?.status !== "ok") return false;
  if (mine === asked && source === commands) show(answered.data);
  return true;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Draws the component again when a nickname changes. The number is another one then, for what is kept between drawings. */
export const useNicknames = (): number => useSyncExternalStore(subscribe, () => version);

/**
 * Once, at the root: says whose nicknames they are, reads them from the core, and draws everything again when one
 * changes. The core leaves out this device's own accounts as it last listed them, so it is asked again when they change.
 */
export function useNicknameAccounts() {
  const { commands } = useBackend();
  const { accounts, activeAccountRef } = useSession();
  const active = accounts.find(({ accountRef }) => accountRef === activeAccountRef)?.accountIdHex ?? null;
  const local = accounts.map(({ accountIdHex }) => accountIdHex).join();
  useLayoutEffect(() => setNicknameAccounts(active, local === "" ? [] : local.split(",")), [active, local]);
  useEffect(() => void followNicknames(commands), [commands, local]);
  useNicknames();
}

/**
 * The one name somebody is shown under: the name the active account gave them, else `chosen`, the name the core chose
 * for them (`displayName`, `resolvedName`: the profile's, else this device's label; core/crates/domain/src/chats/people/
 * types.rs `shown_name`). Null: they are shown by a short key. The nickname moves into the core's answers with the view
 * models of P4.9 and P4.17 to P4.19.
 */
export const shownName = (accountIdHex: string | null | undefined, chosen: string | null | undefined): string | null =>
  (accountIdHex ? nicknameOf(accountIdHex) : null) ?? chosen ?? null;
