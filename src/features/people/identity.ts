// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/IdentityPresentation.swift and
// whitenoise-ios/whitenoise-ios/Recipients/RecipientIdentifierQuery.swift (classify), RecipientPasteboard.swift and
// RecipientBrowseState.swift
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

/**
 * What a text looks like. Rust says what it is; but a key or an address is not searched for meanwhile, and an address, which
 * asks a server, waits for the typing to stop.
 */
export function identifierShape(text: string): "reference" | "address" | null {
  const trimmed = text.trim();
  if (isKey(trimmed) || /^(nostr:|marmot:\/\/|npub1|nprofile1)/i.test(trimmed)) return "reference";
  return /^[^@]+@[^@]+\.[^@]+$/.test(trimmed) ? "address" : null;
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
