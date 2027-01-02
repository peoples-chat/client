// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/ChatList/SidebarGlobalSearchViewModel.swift and
// whitenoise-mac/whitenoise-mac/Core/WorkspaceState+GlobalMessageSearch.swift (opening a result)
// Searching all of an account's messages: the query, the newest 50 matches, and the one the keyboard chose. The core picks
// the chats and names the senders (core/crates/domain/src/api/search.rs).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useBackend } from "../../backend/context";
import { useT, userFacingError } from "../../i18n";
import { titleOf } from "../chats/preview";
import {
  type GlobalSearchResult,
  nextSelection,
  previousSelection,
  RESULT_LIMIT,
  reanchoredSelection,
  searchAllMessages,
} from "./engine";

export const GLOBAL_DEBOUNCE_MS = 250;

export interface Searcher {
  scopeId: string;
}

export interface ShownResult extends GlobalSearchResult {
  /** Its chat's title as the list writes it; empty when the chat cannot be read. */
  chatTitle: string;
}

export type GlobalSearchPhase =
  | { phase: "idle" }
  | { phase: "searching" }
  | { phase: "failed"; error: string }
  | { phase: "ready"; results: ShownResult[] };

export function useGlobalSearch(searcher: Searcher, debounceMs = GLOBAL_DEBOUNCE_MS) {
  const backend = useBackend();
  const t = useT();
  const [query, setQuery] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<{ key: string; phase: GlobalSearchPhase }>();
  const [selected, setSelected] = useState<string | null>(null);
  const immediate = useRef(false);
  const translate = useRef(t);
  useEffect(() => {
    translate.current = t;
  });

  const key = JSON.stringify([searcher.scopeId, query, attempt]);
  // Whether the query has words is the core's to say: a query of only signs comes back without any, as idle.
  const searching = query.trim() !== "";

  useEffect(() => {
    if (!searching) return;
    const stop = new AbortController();
    const run = async () => {
      try {
        const found = await searchAllMessages(backend, searcher.scopeId, query);
        if (stop.signal.aborted) return;
        if (found.words.length === 0) {
          setSettled({ key, phase: { phase: "idle" } });
          return;
        }
        const results = found.results.map(
          (result): ShownResult => ({ ...result, chatTitle: result.chat ? titleOf(result.chat, translate.current) : "" }),
        );
        setSettled({ key, phase: { phase: "ready", results } });
        setSelected((before) => reanchoredSelection(before, results.map(({ id }) => id)));
      } catch (error) {
        if (stop.signal.aborted) return;
        setSettled({ key, phase: { phase: "failed", error: userFacingError(error) } });
        setSelected(null);
      }
    };
    // Try Again does not wait.
    const delay = immediate.current ? 0 : debounceMs;
    immediate.current = false;
    const timer = setTimeout(() => void run(), delay);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [backend, searcher, key, query, searching, debounceMs]);

  const phase: GlobalSearchPhase = !searching
    ? { phase: "idle" }
    : settled?.key === key
      ? settled.phase
      : { phase: "searching" };
  const results = phase.phase === "ready" ? phase.results : [];
  const ids = useMemo(() => results.map(({ id }) => id), [results]);

  return {
    query,
    setQuery: useCallback((next: string) => {
      setQuery(next);
      setSelected(null);
    }, []),
    phase,
    results,
    /** Only when there are results; the 50 newest are all that is looked for. */
    truncated: results.length >= RESULT_LIMIT,
    selected: phase.phase === "ready" ? selected : null,
    setSelected,
    retry: useCallback(() => {
      immediate.current = true;
      setAttempt((count) => count + 1);
    }, []),
    /** ↓ or ↑ in the field; false when there is nothing to move to, and the key is the field's. */
    moveSelection(down: boolean): boolean {
      if (phase.phase !== "ready" || results.length === 0) return false;
      const target = down ? nextSelection(selected, ids) : previousSelection(selected, ids);
      if (target === null) return false;
      setSelected(target);
      return true;
    },
    selectedResult: () => (phase.phase === "ready" ? (results.find(({ id }) => id === selected) ?? null) : null),
  };
}

export type GlobalSearching = ReturnType<typeof useGlobalSearch>;
