// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/IdentityPresentation.swift and
// whitenoise-ios/whitenoise-ios/Recipients/RecipientPasteboard.swift
// Pure rules of the lists of people.
import type { UserProfile } from "../../backend/backend";
import { personName } from "../chats/text";
import { short } from "../settings/account/rules";

const isKey = (text: string) => /^[0-9a-f]{64}$/i.test(text);

/** What somebody is called, made safe. A key published as a name is none. */
export function usableName(...names: (string | null | undefined)[]): string | null {
  for (const raw of names) {
    const name = personName(raw);
    if (name !== null && !isKey(name)) return name;
  }
  return null;
}

export const profileName = (profile: UserProfile | null | undefined) =>
  usableName(profile?.displayName, profile?.name);


/** A row's two lines: the name over the key, or the key alone. Never a hex key. */
export function personLines(name: string | null, npub: string): { title: string; npub: string | null } {
  return name === null ? { title: short(npub), npub: null } : { title: name, npub: short(npub) };
}

/** What can tell two people with one name apart, without their key. */
export interface Distinction {
  /** The address (name@domain) their profile names. */
  address: string | null;
  /** In how many of the account's chats they are. */
  sharedChats: number;
}

export const noDistinction: Distinction = { address: null, sharedChats: 0 };

const sameName = (name: string) => name.normalize("NFC").trim().toLocaleLowerCase();

/** The address as it is shown: "_@domain" is the domain itself, as NIP-05 has it. */
export function shownAddress(raw: string | null | undefined): string | null {
  const address = raw?.trim();
  if (!address || !address.includes("@")) return null;
  return address.startsWith("_@") ? address.slice(2) : address;
}

/**
 * Each row's second line, drawn as 5.2.6: none, unless another row has the same name. Then the address, or else the
 * number of chats with the person; never a key.
 */
export function secondLines<T>(
  rows: readonly T[],
  nameOf: (row: T) => string,
  distinctionOf: (row: T) => Distinction,
  inChats: (count: number) => string,
): (string | null)[] {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(sameName(nameOf(row)), (counts.get(sameName(nameOf(row))) ?? 0) + 1);
  return rows.map((row) => {
    if ((counts.get(sameName(nameOf(row))) ?? 0) < 2) return null;
    const { address, sharedChats } = distinctionOf(row);
    return shownAddress(address) ?? (sharedChats > 0 ? inChats(sharedChats) : null);
  });
}

/** Longer text is a document and not a reference. */
const maxPasteLength = 1024;

export function pastedQuery(raw: string): string | null {
  const trimmed = raw.trim();
  return trimmed === "" || [...trimmed].length > maxPasteLength ? null : trimmed;
}
