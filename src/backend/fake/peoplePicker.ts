// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Recipients/RecipientSearch.swift,
// RecipientCandidate.swift, RecipientUserSearch.swift, RecipientQueryModel.swift, RecipientIdentifierQuery.swift and
// RecipientBrowseState.swift
// A picker of people, as core/crates/domain/src/chats/people/picker.rs makes it.
import type {
  Contact,
  OpenError,
  PeoplePicker,
  PersonProfile,
  PickedPerson,
  PickerMode,
  PickerResolution,
  PickerShows,
  RecipientResolution,
  UserSearchState,
} from "../backend";
import { webHost } from "../../features/lock/links";

export const SEARCH_WAIT_MS = 300;
export const RESOLVE_WAIT_MS = 350;
export const FETCHED_AT_MOST = 24;

interface Candidate {
  accountIdHex: string;
  npub: string;
  name: string | null;
  nip05: string | null;
  pictureUrl: string | null;
  sharedChatCount: number;
  followed: boolean;
  nickname: string | null;
}

const isKey = (text: string) => /^[0-9a-f]{64}$/i.test(text);
const web = webHost.replaceAll(".", "\\.");
const referenceStart = new RegExp(`^(nostr:|marmot://|(https://${web}/)?(npub1|nprofile1))`, "i");

export function shape(text: string): "reference" | "address" | null {
  const trimmed = text.trim();
  if (isKey(trimmed) || referenceStart.test(trimmed)) return "reference";
  return /^[^@]+@[^@]+\.[^@]+$/.test(trimmed) ? "address" : null;
}

export function inviteName(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === "" || shape(trimmed) !== null) return null;
  return /\/|^www\.|\S@\S/i.test(trimmed) ? null : trimmed;
}

const candidatesOf = (contacts: Contact[]): Candidate[] =>
  contacts.map(({ person, followed }) => ({
    accountIdHex: person.accountIdHex.toLowerCase(),
    npub: person.npub,
    name: person.displayName,
    nip05: person.profile?.nip05 ?? null,
    pictureUrl: person.pictureUrl,
    sharedChatCount: person.sharedChatCount,
    followed,
    nickname: null,
  }));

const found = (search: UserSearchState): Candidate[] =>
  search.results.map((result) => ({
    accountIdHex: result.accountIdHex.toLowerCase(),
    npub: result.npub,
    name: result.displayName,
    nip05: result.profile?.nip05 ?? null,
    pictureUrl: result.pictureUrl,
    sharedChatCount: 0,
    followed: result.isFollowedBySearcher,
    nickname: null,
  }));

const folded = (text: string) => text.trim().normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const hasKey = ({ npub, accountIdHex }: Candidate, needle: string) =>
  [...needle].length >= 4 && (npub.toLowerCase().startsWith(needle) || accountIdHex.toLowerCase().startsWith(needle));

/** Names that start with the query, then names that contain it, then addresses that contain it and keys that start
 * with it. */
function browse(people: Candidate[], query: string, excluded: ReadonlySet<string>): Candidate[] {
  const seen = new Set(excluded);
  const eligible = people.filter(({ accountIdHex }) => !seen.has(accountIdHex) && Boolean(seen.add(accountIdHex)));
  const needle = folded(query);
  if (needle === "") return eligible;
  const starting: Candidate[] = [];
  const containing: Candidate[] = [];
  const identified: Candidate[] = [];
  for (const person of eligible) {
    const names = [person.name, person.nickname].filter((name) => name !== null).map(folded);
    if (names.some((name) => name.startsWith(needle))) starting.push(person);
    else if (names.some((name) => name.includes(needle))) containing.push(person);
    else if ((person.nip05 !== null && folded(person.nip05).includes(needle)) || hasKey(person, needle)) {
      identified.push(person);
    }
  }
  return [...starting, ...containing, ...identified];
}

/** Each once, those followed first. Who is both keeps the account's name and picture, and gets the search's address. */
function merge(people: Candidate[], results: Candidate[], excluded: ReadonlySet<string>): Candidate[] {
  const byId = new Map<string, Candidate>();
  for (const result of results) if (!byId.has(result.accountIdHex)) byId.set(result.accountIdHex, result);
  const enriched = people.map((candidate) => {
    const result = byId.get(candidate.accountIdHex);
    if (!result) return candidate;
    return {
      ...candidate,
      followed: result.followed,
      nip05: result.nip05 ?? candidate.nip05,
      name: candidate.name ?? result.name,
      pictureUrl: candidate.pictureUrl ?? result.pictureUrl,
    };
  });
  const seen = new Set(excluded);
  const merged = [...enriched, ...results].filter(
    ({ accountIdHex }) => !seen.has(accountIdHex) && Boolean(seen.add(accountIdHex)),
  );
  return merged.sort((a, b) => Number(b.followed) - Number(a.followed));
}

interface Known {
  text: string;
  excluded: ReadonlySet<string>;
  people: Candidate[] | { error: OpenError };
  search: UserSearchState | null;
  named: { type: "resolving" } | RecipientResolution;
  person: PersonProfile | null;
  nicknames: ReadonlyMap<string, string>;
}

function modeOf(known: Known): PickerMode {
  if (known.text.trim() === "") return "browse";
  return shape(known.text) !== null && known.named.type !== "none" ? "resolve" : "search";
}

const offered = (candidate: Candidate): PickedPerson => ({
  accountIdHex: candidate.accountIdHex,
  npub: candidate.npub,
  memberRef: candidate.npub,
  name: candidate.nickname ?? candidate.name,
  pictureUrl: candidate.pictureUrl,
  distinction: { address: candidate.nip05, sharedChats: candidate.sharedChatCount },
});

function present(known: Known): PeoplePicker {
  const mode = modeOf(known);
  const trimmed = known.text.trim();
  const named = (people: Candidate[]) =>
    people.map((person) => ({ ...person, nickname: known.nicknames.get(person.accountIdHex) ?? null }));
  const loadError = Array.isArray(known.people) ? null : known.people.error;
  const people = named(Array.isArray(known.people) ? known.people : []);
  const search =
    mode !== "search"
      ? { isSearching: false, isIncomplete: false, didFail: false }
      : known.search === null
        ? { isSearching: true, isIncomplete: false, didFail: false }
        : {
            isSearching: known.search.isSearching,
            isIncomplete: known.search.isIncomplete,
            didFail: known.search.didFail,
          };
  const results = named(mode === "search" && known.search !== null ? found(known.search) : []);
  const shownPeople = merge(browse(people, trimmed, known.excluded), results, known.excluded).map(offered);
  let shows: PickerShows;
  if (shownPeople.length > 0) shows = "people";
  else if (loadError !== null) shows = "failed";
  else if (search.isSearching) shows = "awaitingSearch";
  else shows = trimmed === "" ? "noPeople" : "noMatches";
  return {
    mode,
    people: shownPeople,
    shows,
    loadError,
    search,
    resolution: mode === "resolve" ? resolutionOf(known, people) : null,
    inviteName: inviteName(trimmed),
  };
}

function resolutionOf(known: Known, people: Candidate[]): PickerResolution {
  const { named } = known;
  if (named.type === "resolving" || named.type === "none") return { type: "resolving" };
  if (named.type !== "resolved") return { type: named.type };
  const { member, queriedNip05 } = named;
  const id = member.accountIdHex.toLowerCase();
  if (known.excluded.has(id)) return { type: "excluded", accountIdHex: id };
  const person = people.find(({ accountIdHex }) => accountIdHex === id);
  const profile = known.person?.accountIdHex.toLowerCase() === id ? known.person : null;
  const declared = profile?.profile?.nip05 ?? person?.nip05 ?? null;
  return {
    type: "resolved",
    person: {
      accountIdHex: member.accountIdHex,
      npub: member.npub,
      memberRef: member.memberRef,
      name: known.nicknames.get(id) ?? person?.name ?? profile?.displayName ?? null,
      pictureUrl: person?.pictureUrl ?? profile?.pictureUrl ?? null,
      distinction: { address: declared, sharedChats: person?.sharedChatCount ?? 0 },
    },
    verified: queriedNip05 !== null && declared?.trim().toLowerCase() === queriedNip05,
  };
}

/** What a picker asks of the account, the relays and the domains. */
export interface PickerPorts {
  contacts(): Promise<Contact[] | { error: OpenError }>;
  /** Follows a search; answers with how to close it. `over`: it ended, or failed. */
  search(query: string, show: (state: UserSearchState) => void, over: (failed: boolean) => void): Promise<() => void>;
  resolve(text: string): Promise<RecipientResolution>;
  /** What this device knows, then with `fetch` what the relays have; null when that failed. */
  person(accountIdHex: string, fetch: boolean): Promise<PersonProfile | null>;
  nicknames(): ReadonlyMap<string, string>;
  /** Tells when the account changed a name; answers with how to stop. */
  renamed(tell: () => void): () => void;
}

export interface OpenPicker {
  first: PeoplePicker;
  typed(text: string): void;
  close(): void;
}

/** As the core's `PickerSource`: reads the account's people once, and then for each text searches or looks up. */
export async function openPicker(
  ports: PickerPorts,
  text: string,
  excluded: readonly string[],
  show: (picker: PeoplePicker) => void,
): Promise<OpenPicker> {
  const contacts = await ports.contacts();
  const known: Known = {
    text: "",
    excluded: new Set(excluded.map((id) => id.toLowerCase())),
    people: Array.isArray(contacts) ? candidatesOf(contacts) : contacts,
    search: null,
    named: { type: "resolving" },
    person: null,
    nicknames: ports.nicknames(),
  };
  let open = true;
  let last: string | null = null;
  let attempt = 0;
  let stop: (() => void)[] = [];
  const emit = () => {
    if (!open) return;
    const picker = present(known);
    const json = JSON.stringify(picker);
    if (json === last) return;
    last = json;
    show(picker);
  };

  const search = (current: number, query: string) => {
    const timer = setTimeout(() => {
      void ports
        .search(
          query,
          (state) => {
            if (current !== attempt) return;
            known.search = state;
            emit();
          },
          (failed) => {
            if (current !== attempt) return;
            const before = known.search ?? { results: [], isSearching: false, isIncomplete: false, didFail: false };
            known.search = { ...before, isSearching: false, didFail: before.didFail || failed };
            emit();
          },
        )
        .then((close) => (current === attempt && open ? stop.push(close) : close()));
    }, SEARCH_WAIT_MS);
    stop.push(() => clearTimeout(timer));
  };

  const typed = (next: string) => {
    const before = known.text;
    known.text = next;
    if (last !== null && before.trim() === next.trim()) return;
    attempt += 1;
    const current = attempt;
    for (const close of stop) close();
    stop = [];
    Object.assign(known, { search: null, named: { type: "resolving" }, person: null });
    const trimmed = next.trim();
    const mode = modeOf(known);
    if (mode === "search") search(current, trimmed);
    if (mode !== "resolve") return;
    const timer = setTimeout(
      () =>
        void (async () => {
          const resolution = await ports.resolve(trimmed);
          const id = resolution.type === "resolved" ? resolution.member.accountIdHex : null;
          const person = id === null ? null : await ports.person(id, false);
          if (current !== attempt) return;
          Object.assign(known, { named: resolution, person });
          if (resolution.type === "none") search(current, trimmed);
          emit();
          if (id === null) return;
          const fetched = await ports.person(id, true);
          if (current !== attempt || fetched === null) return;
          known.person = fetched;
          emit();
        })(),
      shape(trimmed) === "address" ? RESOLVE_WAIT_MS : 0,
    );
    stop.push(() => clearTimeout(timer));
  };

  typed(text);
  const first = present(known);
  last = JSON.stringify(first);

  // The names it lacks, one after the other.
  void (async () => {
    if (!Array.isArray(known.people)) return;
    const lacking = known.people.slice(0, FETCHED_AT_MOST).filter(({ name }) => name === null);
    for (const { accountIdHex } of lacking) {
      if (!open) return;
      const person = await ports.person(accountIdHex, true);
      if (!open || person === null || !Array.isArray(known.people)) continue;
      known.people = known.people.map((candidate) =>
        candidate.accountIdHex !== person.accountIdHex.toLowerCase()
          ? candidate
          : {
              ...candidate,
              name: candidate.name ?? person.displayName,
              pictureUrl: candidate.pictureUrl ?? person.pictureUrl,
              nip05: candidate.nip05 ?? person.profile?.nip05 ?? null,
            },
      );
      emit();
    }
  })();

  const unfollow = ports.renamed(() => {
    known.nicknames = ports.nicknames();
    emit();
  });

  return {
    first,
    typed: (next) => {
      typed(next);
      emit();
    },
    close: () => {
      open = false;
      attempt += 1;
      for (const close of stop) close();
      unfollow();
    },
  };
}
