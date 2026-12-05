// SPDX-License-Identifier: AGPL-3.0-only
// After White Noise: whitenoise-ios/whitenoise-ios/Recipients/RecipientDirectory.swift (the people of the chats) and
// RecipientQueryModel.swift (those followed first), drawn as "Contacts" in m-new-chat and d-new-chat
// Who a picker lists before anything is typed: the people the account follows, its contacts, then the others of its chats.
import type { CachedIdentity, KnownPerson } from "../../backend/backend";
import { profileNpub } from "../conversation/messages/bech32";
import { profileName, usableName } from "./identity";

const id = (accountIdHex: string) => accountIdHex.toLowerCase();

/** How many ids `cachedIdentities` takes at once. */
export const identityPage = 100;

/** A followed person with no chat, as far as this device knows them. */
function followedOnly(accountIdHex: string, identity: CachedIdentity | undefined): KnownPerson | null {
  const npub = profileNpub(accountIdHex);
  if (npub === null) return null;
  return {
    accountIdHex,
    npub,
    lastActivityAt: 0,
    directChatGroupIdHex: null,
    sharedChatCount: 0,
    displayName: identity?.resolvedName ?? null,
    profile: identity?.profile ?? null,
    pictureUrl: identity?.pictureUrl ?? null,
  };
}

const nameOf = (person: KnownPerson) => usableName(person.displayName) ?? profileName(person.profile);

/** By name; who has none last, in the order of their keys. */
function byName(a: KnownPerson, b: KnownPerson): number {
  const [first, second] = [nameOf(a), nameOf(b)];
  if (first !== null && second !== null) return first.localeCompare(second) || a.accountIdHex.localeCompare(b.accountIdHex);
  if (first !== second) return first === null ? 1 : -1;
  return a.accountIdHex.localeCompare(b.accountIdHex);
}

/**
 * Those followed first: of the chats by their latest activity, then the others by name. After them everybody else of the
 * chats, by their latest activity. `identities` are what this device knows of the followed, by lower-case id.
 */
export function contactsFirst(
  known: readonly KnownPerson[],
  follows: readonly string[],
  identities: ReadonlyMap<string, CachedIdentity>,
): KnownPerson[] {
  const followed = new Set(follows.map(id));
  const inChats = new Set(known.map(({ accountIdHex }) => id(accountIdHex)));
  const isFollowed = ({ accountIdHex }: KnownPerson) => followed.has(id(accountIdHex));
  const others = [...followed]
    .filter((accountIdHex) => !inChats.has(accountIdHex))
    .flatMap((accountIdHex) => followedOnly(accountIdHex, identities.get(accountIdHex)) ?? [])
    .sort(byName);
  return [...known.filter(isFollowed), ...others, ...known.filter((person) => !isFollowed(person))];
}

/** The followed of `follows` that no chat tells of, a page of `identityPage` each. */
export function identityPages(known: readonly KnownPerson[], follows: readonly string[]): string[][] {
  const inChats = new Set(known.map(({ accountIdHex }) => id(accountIdHex)));
  const missing = [...new Set(follows.map(id))].filter((accountIdHex) => !inChats.has(accountIdHex));
  const pages: string[][] = [];
  for (let start = 0; start < missing.length; start += identityPage) pages.push(missing.slice(start, start + identityPage));
  return pages;
}
