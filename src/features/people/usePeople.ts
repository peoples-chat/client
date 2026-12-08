// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Recipients/RecipientDirectory.swift,
// RecipientQueryModel.swift, RecipientQueryMode.swift and RecipientUserSearch.swift
// The people a picker lists for what is typed into it: those of the account's chats, those a search finds, or the one person
// an identifier names. Another picker (a new group, new members) uses the same hook.
import { useCallback, useEffect, useMemo, useState } from "react";
import type { CachedIdentity, PersonProfile, RecipientResolution, UserSearchState } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useLoad } from "../../backend/hooks";
import {
  browse,
  foundCandidate,
  knownCandidate,
  mergeCandidates,
  RESOLVE_DEBOUNCE_MS,
  SEARCH_DEBOUNCE_MS,
} from "../../backend/people";
import { followSubscription } from "../../backend/subscription";
import { nicknameOf, useNicknames } from "../profile/nicknames";
import { contactsFirst, identityPages } from "./contacts";
import { browseState, type Distinction, identifierShape, profileName, referenceText, usableName } from "./identity";

export interface Person {
  accountIdHex: string;
  npub: string;
  /** What to pass to a command: the one a resolution answered with, else the `npub`. */
  memberRef: string;
  name: string | null;
  pictureUrl: string | null;
  /** What tells them from somebody of the same name. */
  distinction: Distinction;
}

export type Resolution =
  | { type: "resolving" | "noProfile" | "failed" | "invalid" }
  /** Named, but one of those who are never offered. */
  | { type: "excluded"; accountIdHex: string }
  | { type: "resolved"; person: Person; verified: boolean };

export interface UserSearch {
  state: UserSearchState;
  retry: () => void;
}

/** How many of the latest people without a profile get one fetched. */
const warmupLimit = 24;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const noKeys: string[] = [];

/** Profiles that are missing here, fetched once each. Nothing comes of one that cannot be. */
export function useFetchedProfiles(npubs: string[]): ReadonlyMap<string, PersonProfile> {
  const { commands } = useBackend();
  const [fetched, setFetched] = useState<ReadonlyMap<string, PersonProfile>>(new Map());
  const key = npubs.join(" ");
  useEffect(() => {
    let current = true;
    for (const npub of key.split(" ").filter(Boolean)) {
      commands.refreshProfile(npub).then(
        (answer) => {
          if (current && answer.status === "ok") {
            setFetched((before) => new Map(before).set(answer.data.accountIdHex, answer.data));
          }
        },
        () => {},
      );
    }
    return () => {
      current = false;
    };
  }, [commands, key]);
  return fetched;
}

/** The people of the account's chats and those it follows, contacts first. Follows that cannot be read leave the chats'. */
function useDirectory(scopeId: string) {
  const { commands } = useBackend();
  const { state, reload } = useLoad(
    useCallback(async () => {
      const [known, follows] = await Promise.all([
        unwrap(commands.knownPeople(scopeId)),
        unwrap(commands.accountFollows(scopeId)).catch((): string[] => []),
      ]);
      const identities = new Map<string, CachedIdentity>();
      for (const page of identityPages(known, follows)) {
        const answer = await commands.cachedIdentities(page).catch(() => null);
        if (answer?.status !== "ok") continue;
        for (const identity of answer.data) identities.set(identity.requestedId.toLowerCase(), identity);
      }
      return { people: contactsFirst(known, follows, identities), follows: new Set(follows.map((id) => id.toLowerCase())) };
    }, [commands, scopeId]),
  );
  const known = state.status === "ready" ? state.data.people : null;
  const follows = state.status === "ready" ? state.data.follows : noFollows;
  const missing = useMemo(
    () =>
      known === null
        ? noKeys
        : known.slice(0, warmupLimit).flatMap(({ npub, profile }) => (profile === null ? [npub] : [])),
    [known],
  );
  const fetched = useFetchedProfiles(missing);
  const people = useMemo(
    () =>
      (known ?? []).map((person) => {
        const profile = person.profile ?? fetched.get(person.accountIdHex)?.profile ?? null;
        return {
          ...person,
          profile,
          pictureUrl: person.pictureUrl ?? fetched.get(person.accountIdHex)?.pictureUrl ?? null,
          name: usableName(person.displayName) ?? profileName(profile),
        };
      }),
    [known, fetched],
  );
  return { state, reload, people, follows };
}

const noFollows: ReadonlySet<string> = new Set();

type Classified = { type: "resolving" } | RecipientResolution;

/** What Rust makes of a text that looks like an identifier. `none` for other text. */
function useIdentifier(text: string): { classified: Classified; retry: () => void } {
  const { commands } = useBackend();
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<{ key: string; answer: RecipientResolution }>();
  const trimmed = referenceText(text);
  const shape = identifierShape(trimmed);
  const key = JSON.stringify([trimmed, attempt]);

  useEffect(() => {
    if (shape === null) return;
    let current = true;
    const settle = (answer: RecipientResolution) => {
      if (current) setSettled({ key, answer });
    };
    const resolve = () =>
      void unwrap(commands.resolveRecipient(trimmed)).then(settle, () => settle({ type: "failed" }));
    const timer = setTimeout(resolve, shape === "address" ? RESOLVE_DEBOUNCE_MS : 0);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [commands, trimmed, shape, key]);

  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  if (shape === null) return { classified: { type: "none" }, retry };
  return { classified: settled?.key === key ? settled.answer : { type: "resolving" }, retry };
}

const idle: UserSearchState = { results: [], isSearching: false, isIncomplete: false, didFail: false };
const starting: UserSearchState = { ...idle, isSearching: true };

/** A live search. Its results are kept as long as they are shown. `query` null: nothing is searched for. */
function useUserSearch(scopeId: string, query: string | null): UserSearch {
  const backend = useBackend();
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([scopeId, query, attempt]);
  const [shown, setShown] = useState<{ key: string; state: UserSearchState }>();

  useEffect(() => {
    if (query === null) return;
    let stop = () => {};
    let over = false;
    const show = (state: UserSearchState) => setShown({ key, state });
    const finish = (didFail: boolean) => {
      over = true;
      stop();
      setShown((before) => {
        const last = before?.key === key ? before.state : idle;
        return { key, state: { ...last, isSearching: false, didFail: last.didFail || didFail } };
      });
    };
    const timer = setTimeout(() => {
      stop = followSubscription<UserSearchState>(
        backend,
        (channel) => backend.commands.openUserSearch(scopeId, query, channel),
        {
          onSnapshot: show,
          onUpdate: show,
          // The user is asked whether to try again.
          onError: () => finish(true),
          onScopeClosed: () => finish(false),
        },
      );
      if (over) stop();
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [backend, scopeId, query, key]);

  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  const state = query === null ? idle : shown?.key === key ? shown.state : starting;
  return { state, retry };
}

/**
 * Everything a picker shows for `text`. `excludedAccountIds` are never offered: oneself, and who is in the group already.
 */
export function usePeople(scopeId: string, text: string, excludedAccountIds: readonly string[]) {
  const directory = useDirectory(scopeId);
  const { classified, retry: retryResolution } = useIdentifier(text);
  const trimmed = text.trim();
  const blank = trimmed === "";
  const mode = blank ? "browse" : classified.type === "none" ? "search" : "resolve";
  const search = useUserSearch(scopeId, mode === "search" ? trimmed : null);

  const byId = useMemo(
    () => new Map(directory.people.map((person) => [person.accountIdHex.toLowerCase(), person])),
    [directory.people],
  );
  const { results } = search.state;
  const nicknames = useNicknames();
  const people = useMemo((): Person[] => {
    const known = (id: string) => byId.get(id.toLowerCase());
    const { follows } = directory;
    const matching = browse(
      // Those followed stay first when a search adds others (mergeCandidates).
      directory.people.map((person) => ({
        ...knownCandidate(person),
        isFollowedBySearcher: follows.has(person.accountIdHex.toLowerCase()),
      })),
      trimmed,
      ({ accountIdHex, profile }) => ({
        displayName: known(accountIdHex)?.name,
        nickname: nicknameOf(accountIdHex),
        nip05: profile?.nip05,
      }),
      excludedAccountIds,
    );
    return mergeCandidates(matching, results.map(foundCandidate), excludedAccountIds).map((candidate) => ({
      accountIdHex: candidate.accountIdHex,
      npub: candidate.npub,
      memberRef: candidate.npub,
      name:
        nicknameOf(candidate.accountIdHex) ?? known(candidate.accountIdHex)?.name ?? profileName(candidate.profile),
      pictureUrl: known(candidate.accountIdHex)?.pictureUrl ?? candidate.pictureUrl,
      distinction: {
        address: candidate.profile?.nip05 ?? known(candidate.accountIdHex)?.profile?.nip05 ?? null,
        sharedChats: known(candidate.accountIdHex)?.sharedChatCount ?? candidate.sharedChatCount,
      },
    }));
  }, [directory.people, directory.follows, byId, results, trimmed, excludedAccountIds, nicknames]);

  // A key or an address was typed on purpose, so the profile is fetched; who is only found by a search is not.
  const named = classified.type === "resolved" ? classified.member : null;
  const namedNpub = named?.npub;
  const fetched = useFetchedProfiles(useMemo(() => (namedNpub === undefined ? noKeys : [namedNpub]), [namedNpub]));
  const cached = useCachedProfile(namedNpub ?? null);

  let resolution: Resolution | null = null;
  if (mode === "resolve") {
    if (classified.type === "resolved") {
      const { member, queriedNip05 } = classified;
      const id = member.accountIdHex;
      const known = byId.get(id.toLowerCase());
      const profile = fetched.get(id) ?? (cached?.accountIdHex === id ? cached : null);
      const declared = profile?.profile?.nip05 ?? known?.profile?.nip05;
      resolution = excludedAccountIds.some((excluded) => same(excluded, id))
        ? { type: "excluded", accountIdHex: id }
        : {
            type: "resolved",
            person: {
              accountIdHex: id,
              npub: member.npub,
              memberRef: member.memberRef,
              name: nicknameOf(id) ?? known?.name ?? usableName(profile?.displayName) ?? profileName(profile?.profile),
              pictureUrl: known?.pictureUrl ?? profile?.pictureUrl ?? null,
              distinction: { address: declared ?? null, sharedChats: known?.sharedChatCount ?? 0 },
            },
            verified: queriedNip05 !== null && declared?.trim().toLowerCase() === queriedNip05,
          };
    } else if (classified.type !== "none") {
      resolution = { type: classified.type };
    }
  }

  return {
    mode,
    people,
    browseState: browseState({
      count: people.length,
      loading: directory.state.status === "loading",
      failed: directory.state.status === "failed",
      searching: search.state.isSearching,
      blank,
    }),
    loadError: directory.state.status === "failed" ? directory.state.error : null,
    reload: directory.reload,
    search,
    resolution,
    retryResolution,
  };
}

export type People = ReturnType<typeof usePeople>;

/** What this device knows, at once, while the profile is fetched. */
function useCachedProfile(npub: string | null): PersonProfile | null {
  const { commands } = useBackend();
  const load = useCallback(
    async () => (npub === null ? null : unwrap(commands.personProfile(npub))),
    [commands, npub],
  );
  const { state } = useLoad(load);
  return state.status === "ready" ? state.data : null;
}
