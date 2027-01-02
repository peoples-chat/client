// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Recipients/RecipientDirectory.swift,
// RecipientQueryModel.swift, RecipientQueryMode.swift and RecipientUserSearch.swift
// The people a picker lists for what is typed into it, as the core's picker says (`openPeoplePicker`). Every picker (a
// new chat, a new group, new members, a call, a contact to share) uses the same hook.
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  PeoplePicker,
  PersonProfile,
  PickedPerson,
  PickerResolution,
  PickerShows,
  SearchProgress,
} from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { followSubscription } from "../../backend/subscription";
import { useLatest } from "../../ui/useLatest";

export type Person = PickedPerson;
export type Resolution = PickerResolution;

export interface UserSearch {
  state: SearchProgress;
  retry: () => void;
}

/**
 * What is known of each of `memberRefs`, by lowercase account id: at once what this device knows, then, as the core
 * fetches them one after the other, the profiles of those it had no name for (`openPeople`).
 */
export function useProfiles(memberRefs: readonly string[]): ReadonlyMap<string, PersonProfile> {
  const backend = useBackend();
  const [known, setKnown] = useState<{ key: string; people: ReadonlyMap<string, PersonProfile> }>();
  const key = memberRefs.join(" ");
  useEffect(() => {
    const refs = key.split(" ").filter(Boolean);
    if (refs.length === 0) return;
    const show = (people: PersonProfile[]) =>
      setKnown({ key, people: new Map(people.map((person) => [person.accountIdHex.toLowerCase(), person])) });
    return followSubscription<PersonProfile[]>(backend, (channel) => backend.commands.openPeople(refs, channel), {
      onSnapshot: show,
      onUpdate: show,
    });
  }, [backend, key]);
  return known?.key === key ? known.people : noPeople;
}

const noPeople: ReadonlyMap<string, PersonProfile> = new Map();

const nobody: Person[] = [];
const idle: SearchProgress = { isSearching: false, isIncomplete: false, didFail: false };

/** The last state, for the picker opened with `key`; `error` while it could not be followed. */
type Shown = { key: string; picker: PeoplePicker | null; error: unknown };

/**
 * Everything a picker shows for `text`. `excludedAccountIds` are never offered: oneself, and who is in the group
 * already. The picker is opened once for them, and told what is typed afterwards; trying again opens it again.
 */
export function usePeople(scopeId: string, text: string, excludedAccountIds: readonly string[]) {
  const backend = useBackend();
  const [attempt, setAttempt] = useState(0);
  const excluded = excludedAccountIds.join(" ");
  const key = JSON.stringify([scopeId, excluded, attempt]);
  const [shown, setShown] = useState<Shown>();
  const typed = useLatest(text);
  const picker = useRef<{ subId: string; text: string } | null>(null);

  useEffect(() => {
    let opening = typed.current;
    const show = (state: PeoplePicker) => setShown({ key, picker: state, error: null });
    const stop = followSubscription<PeoplePicker>(
      backend,
      (channel) => {
        opening = typed.current;
        return backend.commands.openPeoplePicker(scopeId, opening, excluded.split(" ").filter(Boolean), channel);
      },
      {
        onSnapshot: (state, subId) => {
          picker.current = { subId, text: opening };
          show(state);
          // What was typed while it opened.
          if (typed.current !== opening) {
            picker.current.text = typed.current;
            void backend.commands.typeIntoPeoplePicker(subId, typed.current);
          }
        },
        onUpdate: show,
        onError: (error) => setShown((before) => ({ key, picker: before?.key === key ? before.picker : null, error })),
      },
    );
    return () => {
      picker.current = null;
      stop();
    };
  }, [backend, scopeId, excluded, key, typed]);

  useEffect(() => {
    const open = picker.current;
    if (open === null || open.text === text) return;
    open.text = text;
    void backend.commands.typeIntoPeoplePicker(open.subId, text);
  }, [backend, text]);

  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  const current = shown?.key === key ? shown : null;
  const state = current?.picker ?? null;
  const failed = state === null && current?.error != null;
  const browseState: PickerShows | "loading" = failed ? "failed" : (state?.shows ?? "loading");
  return {
    mode: state?.mode ?? (text.trim() === "" ? "browse" : "search"),
    people: state?.people ?? nobody,
    browseState,
    loadError: state?.loadError ?? (failed ? current?.error : null),
    reload: retry,
    search: { state: state?.search ?? idle, retry } satisfies UserSearch,
    resolution: state?.resolution ?? null,
    retryResolution: retry,
    inviteName: state?.inviteName ?? null,
  };
}

export type People = ReturnType<typeof usePeople>;
