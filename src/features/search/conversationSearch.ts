// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Conversation/ConversationSearchViewModel.swift
// Searching in one conversation: the query, every match in the chat's history, and the cursor the reader steps with.
// Rust matches the whole history for each query (the Mac reads it once and matches each keystroke in its own process;
// here that read would cross IPC). The conversation learns of a match only through `navigate`, which it answers by
// bringing the message on screen.
import {
  type ConversationSearchEntry,
  type ConversationSearchExclusions,
  conversationMatches,
  displayPosition,
  initialIndex,
  newerIndex,
  noExclusions,
  olderIndex,
  reanchoredIndex,
} from "./engine";
import { tokens } from "./text";

export const QUERY_DEBOUNCE_MS = 120;
export const REFRESH_DEBOUNCE_MS = 400;

export interface ConversationSearchState {
  active: boolean;
  query: string;
  /** The matching messages, oldest first. */
  matches: readonly string[];
  currentIndex: number | null;
  /** A query waits for its matches. */
  searching: boolean;
  /** The matches of the query could not be found. */
  failed: boolean;
  /** Changes each time the search is opened, also when it was open: the field takes the focus again. */
  focusRequest: number;
}

export interface ConversationSearchOptions {
  /** Every message of the chat with the words, in order, oldest first. */
  findMatches: (words: string[]) => Promise<ConversationSearchEntry[]>;
  /** Brings a match on screen. Each step asks again, also for the match that is already shown. */
  navigate: (messageId: string) => void;
  queryDebounceMs?: number;
  refreshDebounceMs?: number;
}

const closed: ConversationSearchState = {
  active: false,
  query: "",
  matches: [],
  currentIndex: null,
  searching: false,
  failed: false,
  focusRequest: 0,
};

export function createConversationSearch({
  findMatches,
  navigate,
  queryDebounceMs = QUERY_DEBOUNCE_MS,
  refreshDebounceMs = REFRESH_DEBOUNCE_MS,
}: ConversationSearchOptions) {
  let state = closed;
  const listeners = new Set<() => void>();
  /** What the current query found, before the exclusions; null until it was found. */
  let found: ConversationSearchEntry[] | null = null;
  let exclusions: ConversationSearchExclusions = noExclusions;
  /** The search waiting or under way. A newer one replaces it, and `end` drops it, so a late answer never lands. */
  let pending: { timer: ReturnType<typeof setTimeout> | null } | null = null;
  /** The next result moves the reader to its newest match: after the query changed, not after a recount. */
  let scrollsOnNextResult = false;
  /** The last step went toward newer matches: a match that cannot be shown hands over to the next newer one. */
  let stepsNewer = false;
  /** Coming from a search of all messages: the cursor lands on that message instead of the newest. */
  let preferredAnchor: string | null = null;

  function set(change: Partial<ConversationSearchState>) {
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener();
  }

  const currentMatch = () => {
    const { currentIndex, matches } = state;
    return currentIndex === null ? null : (matches[currentIndex] ?? null);
  };

  function requestNavigation() {
    const id = currentMatch();
    if (id !== null) navigate(id);
  }

  function cancel() {
    if (pending?.timer != null) clearTimeout(pending.timer);
    pending = null;
  }

  function apply(found: string[]) {
    const anchor = currentMatch();
    if (scrollsOnNextResult) {
      scrollsOnNextResult = false;
      stepsNewer = false;
      const preferred = preferredAnchor;
      preferredAnchor = null;
      set({
        matches: found,
        searching: false,
        currentIndex: reanchoredIndex(preferred, found) ?? initialIndex(found.length),
      });
      requestNavigation();
    } else {
      // A recount never moves the reader. When their match is gone, or they had none, the counter shows the total without
      // a place, and the next step lands on the newest match.
      set({ matches: found, searching: false, currentIndex: reanchoredIndex(anchor, found) });
    }
  }

  /**
   * Finds the matches of the query after `delay`. A refresh (the history changed) counts again and keeps what was found
   * when it fails; a new query says it is searching, and that it failed.
   */
  function find(delay: number, refresh: boolean) {
    cancel();
    const words = tokens(state.query);
    if (words.length === 0) {
      found = null;
      set({ matches: [], currentIndex: null, searching: false, failed: false });
      return;
    }
    if (!refresh || found === null) {
      found = null;
      set({ searching: true, failed: false });
    }
    const run: { timer: ReturnType<typeof setTimeout> | null } = { timer: null };
    pending = run;
    const start = () => {
      run.timer = null;
      findMatches(words).then(
        (entries) => {
          if (pending !== run) return;
          pending = null;
          found = entries;
          set({ failed: false });
          apply(conversationMatches(entries, exclusions));
        },
        () => {
          if (pending !== run) return;
          pending = null;
          if (found !== null) return;
          set({ failed: true, searching: false, matches: [], currentIndex: null });
        },
      );
    };
    if (delay > 0) run.timer = setTimeout(start, delay);
    else start();
  }

  function step(index: number | null) {
    if (!state.active || index === null) return;
    set({ currentIndex: index });
    requestNavigation();
  }

  const search = {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** Opens the search, or gives its field the focus again when it is open. */
    activate() {
      set({ focusRequest: state.focusRequest + 1 });
      if (state.active) return;
      set({ active: true, failed: false });
    },

    /** Opens it with a query, such as one coming from a search of all messages, landing on `anchorMessageId` if given. */
    activateWithQuery(selection: string, anchorMessageId: string | null = null) {
      const trimmed = selection.trim();
      if (trimmed === "") {
        search.activate();
        return;
      }
      preferredAnchor = anchorMessageId;
      const wasActive = state.active;
      search.activate();
      if (state.query === trimmed) {
        if (wasActive) {
          scrollsOnNextResult = true;
          find(0, true);
        }
      } else {
        search.setQuery(trimmed);
      }
    },

    end() {
      if (!state.active) return;
      cancel();
      found = null;
      scrollsOnNextResult = false;
      stepsNewer = false;
      preferredAnchor = null;
      set({ ...closed, focusRequest: state.focusRequest });
    },

    setQuery(query: string) {
      if (!state.active || query === state.query) return;
      set({ query });
      scrollsOnNextResult = true;
      find(queryDebounceMs, false);
    },

    /** What the conversation does not show. Changing it counts again without moving the reader. */
    setExclusions(next: ConversationSearchExclusions) {
      exclusions = next;
      // A search under way leaves them out when it lands.
      if (state.active && found !== null && pending === null) apply(conversationMatches(found, exclusions));
    },

    /** The chat's newest message changed. An open search looks again, a burst once, and counts again. */
    historyDidChange() {
      if (state.active && tokens(state.query).length > 0) find(refreshDebounceMs, true);
    },

    goToOlder() {
      stepsNewer = false;
      step(olderIndex(state.currentIndex, state.matches.length));
    },

    goToNewer() {
      stepsNewer = true;
      step(newerIndex(state.currentIndex, state.matches.length));
    },

    /**
     * The conversation could not bring the message on screen (deleted or expired since it was read). It is forgotten;
     * when the reader was on it, they move on in the direction they were stepping, stopping at the ends.
     */
    matchUnavailable(messageId: string) {
      const index = state.matches.lastIndexOf(messageId);
      if (!state.active || index < 0) return;
      found = found?.filter((entry) => entry.messageId !== messageId) ?? null;
      const wasCurrent = state.currentIndex === index;
      const matches = state.matches.filter((_, place) => place !== index);
      let currentIndex = state.currentIndex;
      if (matches.length === 0) currentIndex = null;
      else if (wasCurrent) currentIndex = stepsNewer ? Math.min(index, matches.length - 1) : Math.max(0, index - 1);
      else if (currentIndex !== null && currentIndex > index) currentIndex -= 1;
      set({ matches, currentIndex });
      if (wasCurrent) requestNavigation();
    },

    dispose() {
      cancel();
      listeners.clear();
    },
  };
  return search;
}

export type ConversationSearch = ReturnType<typeof createConversationSearch>;

export const hasQuery = (state: ConversationSearchState) => tokens(state.query).length > 0;

export const currentMatchOf = (state: ConversationSearchState): string | null =>
  state.currentIndex === null ? null : (state.matches[state.currentIndex] ?? null);

/** "1" is the newest match; null without a cursor, which a recount can leave even with matches. */
export function positionOf(state: ConversationSearchState): number | null {
  const { currentIndex, matches } = state;
  if (currentIndex === null || currentIndex >= matches.length) return null;
  return displayPosition(currentIndex, matches.length);
}

export const canGoOlder = (state: ConversationSearchState) =>
  state.active && olderIndex(state.currentIndex, state.matches.length) !== null;

export const canGoNewer = (state: ConversationSearchState) =>
  state.active && newerIndex(state.currentIndex, state.matches.length) !== null;
