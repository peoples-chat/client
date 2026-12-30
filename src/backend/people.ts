// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Recipients/RecipientSearch.swift, RecipientCandidate.swift
// (RecipientCandidate), RecipientUserSearch.swift and RecipientQueryModel.swift (how long they wait)
// What a list of people does with what Rust found: matching, merging, and the addresses of pictures.
import type { AvatarAsset, Backend, KnownPerson, UserProfile, UserSearchResult } from "./backend";

/** How long the typing has to stop before `openUserSearch`. */
export const SEARCH_DEBOUNCE_MS = 300;
/** How long before `resolveRecipient`, which can ask a server. */
export const RESOLVE_DEBOUNCE_MS = 350;

/** Somebody in a list of people: from the account's chats, from a search, or from both. */
export interface RecipientCandidate {
  accountIdHex: string;
  npub: string;
  lastActivityAt: number;
  directChatGroupIdHex: string | null;
  sharedChatCount: number;
  /** As the directory or the search has it. A stranger's is not kept anywhere. */
  profile: UserProfile | null;
  /** The name the core chose for them. */
  displayName: string | null;
  pictureUrl: string | null;
  /** `null`: not from a search. */
  searchRadius: number | null;
  isFollowedBySearcher: boolean;
}

export function knownCandidate(person: KnownPerson): RecipientCandidate {
  const { accountIdHex, npub, lastActivityAt, directChatGroupIdHex, sharedChatCount, profile, pictureUrl, displayName } = person;
  return {
    displayName,
    accountIdHex,
    npub,
    lastActivityAt,
    directChatGroupIdHex,
    sharedChatCount,
    profile,
    pictureUrl,
    searchRadius: null,
    isFollowedBySearcher: false,
  };
}

export function foundCandidate(result: UserSearchResult): RecipientCandidate {
  return {
    accountIdHex: result.accountIdHex.toLowerCase(),
    npub: result.npub,
    lastActivityAt: 0,
    directChatGroupIdHex: null,
    sharedChatCount: 0,
    profile: result.profile,
    displayName: result.displayName,
    pictureUrl: result.pictureUrl,
    searchRadius: result.radius,
    isFollowedBySearcher: result.isFollowedBySearcher,
  };
}

/** What a person is found by. */
export interface MatchFields {
  displayName?: string | null;
  nickname?: string | null;
  nip05?: string | null;
}

const normalized = (text: string) => text.trim().toLowerCase();

/** Without case and accents. */
const folded = (text: string) => text.trim().normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * The people a query matches: names that start with it, then names that contain it, then addresses that contain it and
 * keys that start with it. All of them for a blank query.
 */
export function browse<Person extends { accountIdHex: string; npub: string }>(
  people: Person[],
  query: string,
  fields: (person: Person) => MatchFields,
  excludedAccountIds: Iterable<string> = [],
): Person[] {
  const seen = new Set([...excludedAccountIds].map(normalized));
  const eligible = people.filter((person) => {
    const id = normalized(person.accountIdHex);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  const needle = folded(query);
  if (needle === "") return eligible;
  const starting: Person[] = [];
  const containing: Person[] = [];
  const identified: Person[] = [];
  for (const person of eligible) {
    const { displayName, nickname, nip05 } = fields(person);
    const names = [displayName, nickname].filter((name) => name != null).map(folded);
    if (names.some((name) => name.startsWith(needle))) starting.push(person);
    else if (names.some((name) => name.includes(needle))) containing.push(person);
    else if ((nip05 != null && folded(nip05).includes(needle)) || hasKey(person, needle)) identified.push(person);
  }
  return [...starting, ...containing, ...identified];
}

function hasKey({ npub, accountIdHex }: { accountIdHex: string; npub: string }, needle: string): boolean {
  if (needle.length < 4) return false;
  return npub.toLowerCase().startsWith(needle) || accountIdHex.toLowerCase().startsWith(needle);
}

/**
 * The people of the chats and those a search found, each once: those followed first. Who is both keeps the chats, and
 * gets what the search knows.
 */
export function mergeCandidates(
  known: RecipientCandidate[],
  found: RecipientCandidate[],
  excludedAccountIds: Iterable<string> = [],
): RecipientCandidate[] {
  const results = new Map<string, RecipientCandidate>();
  for (const result of found) {
    const id = normalized(result.accountIdHex);
    if (!results.has(id)) results.set(id, result);
  }
  const enriched = known.map((candidate) => {
    const result = results.get(normalized(candidate.accountIdHex));
    if (!result) return candidate;
    return {
      ...candidate,
      profile: result.profile ?? candidate.profile,
      displayName: result.profile ? result.displayName : candidate.displayName,
      pictureUrl: result.profile ? result.pictureUrl : candidate.pictureUrl,
      searchRadius: result.searchRadius,
      isFollowedBySearcher: result.isFollowedBySearcher,
    };
  });
  const seen = new Set([...excludedAccountIds].map(normalized));
  const merged = [...enriched, ...found].filter(({ accountIdHex }) => {
    const id = normalized(accountIdHex);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return merged.sort((a, b) => Number(b.isFollowedBySearcher) - Number(a.isFollowedBySearcher));
}

/** The address of a picture MDK keeps, or none while it has none. A newer picture has another address. */
export function avatarSrc(backend: Backend, scopeId: string, asset: AvatarAsset | null): string | null {
  if (!asset?.reference || (asset.availability !== "ready" && asset.availability !== "stale")) return null;
  return backend.avatarUrl(`${scopeId}/asset/${asset.contentRevision}/${asset.reference}`);
}

/** The address of a picture a profile names. The web view itself fetches from nobody. */
export function profilePictureSrc(backend: Backend, scopeId: string, pictureUrl: string | null): string | null {
  return pictureUrl === null ? null : backend.avatarUrl(`${scopeId}/picture/${pictureUrl}`);
}

/** The same before any account is open: the inviter's picture on the welcome of an invite link (UI spec P0, card 9). */
export function welcomePictureSrc(backend: Backend, pictureUrl: string | null): string | null {
  return pictureUrl === null ? null : backend.avatarUrl(`welcome/picture/${pictureUrl}`);
}
