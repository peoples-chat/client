// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/IdentityPresentation.swift and
// whitenoise-ios/whitenoise-ios/Recipients/RecipientIdentifierQuery.swift (classify), RecipientPasteboard.swift and
// RecipientBrowseState.swift
// Pure rules of the lists of people.
import type { UserProfile } from "../../backend/backend";
import { personName } from "../chats/text";
import { parseLink } from "../lock/links";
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

/** The text to look up: the key of our web link to a profile (#1114), which Rust does not read; other text as it is. */
export function referenceText(text: string): string {
  const trimmed = text.trim();
  const link = /^https:/i.test(trimmed) ? parseLink(trimmed) : null;
  return link?.kind === "profile" ? link.npub : trimmed;
}

/**
 * What a text looks like. Rust says what it is; but a key or an address is not searched for meanwhile, and an address, which
 * asks a server, waits for the typing to stop.
 */
export function identifierShape(text: string): "reference" | "address" | null {
  const trimmed = referenceText(text);
  if (isKey(trimmed) || /^(nostr:|marmot:\/\/|npub1|nprofile1)/i.test(trimmed)) return "reference";
  return /^[^@]+@[^@]+\.[^@]+$/.test(trimmed) ? "address" : null;
}

/**
 * The typed text as the name of somebody to invite, when it finds nobody (#401); null for a key, a link or an address,
 * which carry no name.
 */
export function nameToInvite(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === "" || identifierShape(trimmed) !== null) return null;
  return /\/|^www\.|\S@\S/i.test(trimmed) ? null : trimmed;
}

/** Longer text is a document and not a reference. */
const maxPasteLength = 1024;

export function pastedQuery(raw: string): string | null {
  const trimmed = raw.trim();
  return trimmed === "" || [...trimmed].length > maxPasteLength ? null : trimmed;
}

export type BrowseState = "people" | "loading" | "failed" | "awaitingSearch" | "noPeople" | "noMatches";

/** What a list of people shows. Nothing while a search can still find somebody: "no matches" would only flash. */
export function browseState(is: {
  count: number;
  loading: boolean;
  failed: boolean;
  searching: boolean;
  blank: boolean;
}): BrowseState {
  if (is.count > 0) return "people";
  if (is.loading) return "loading";
  if (is.failed) return "failed";
  if (is.searching) return "awaitingSearch";
  return is.blank ? "noPeople" : "noMatches";
}
