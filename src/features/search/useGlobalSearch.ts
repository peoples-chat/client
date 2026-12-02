// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/ChatList/SidebarGlobalSearchViewModel.swift and
// whitenoise-mac/whitenoise-mac/Core/WorkspaceState+GlobalMessageSearch.swift (the scopes, the sender names, opening a result)
// Searching all of an account's messages: the query, the newest 50 matches, and the one the keyboard chose.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Backend, PresentedChatRow } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { unfilteredQuery, untilListReady } from "../../backend/chatListQuery";
import { useBackend } from "../../backend/context";
import { useT, userFacingError } from "../../i18n";
import { nicknameOf } from "../profile/nicknames";
import { titleOf } from "../chats/preview";
import {
  abbreviated,
  type GlobalSearchResult,
  nextSelection,
  previousSelection,
  RESULT_LIMIT,
  reanchoredSelection,
  type SearchScope,
  searchAllMessages,
  type SenderNames,
} from "./engine";
import { stripBidiControls, tokens } from "./text";

export const GLOBAL_DEBOUNCE_MS = 250;
const IDENTITY_BATCH = 100;

export interface Searcher {
  scopeId: string;
  accountIdHex: string;
  /** The own account's name, for the own messages. */
  displayName: string;
}

export interface ShownResult extends GlobalSearchResult {
  /** Its chat as the list draws it; null when that cannot be read. */
  chat: PresentedChatRow | null;
}

export type GlobalSearchPhase =
  | { phase: "idle" }
  | { phase: "searching" }
  | { phase: "failed"; error: string }
  | { phase: "ready"; results: ShownResult[] };

const firstNonBlank = (...values: (string | null | undefined)[]) =>
  values.map((value) => (value ? stripBidiControls(value).trim() : "")).find((value) => value !== "") ?? null;

/** The visible chats: the list and the archived ones, each once. */
async function scopesOf(backend: Backend, scopeId: string, signal: AbortSignal): Promise<SearchScope[]> {
  const seen = new Set<string>();
  const scopes: SearchScope[] = [];
  for (const view of ["chats", "archived"] as const) {
    const read = () => backend.commands.chatListIds(scopeId, unfilteredQuery(view));
    const ids = await unwrap(untilListReady(read, { signal }));
    for (const groupId of ids) {
      if (seen.has(groupId)) continue;
      seen.add(groupId);
      // The title is read for the chats that have a match only.
      scopes.push({ groupId, title: "" });
    }
  }
  return scopes;
}

function senderNamesOf(backend: Backend, searcher: Searcher): SenderNames {
  return async (senderIds, signal) => {
    const own = firstNonBlank(searcher.displayName) ?? abbreviated(searcher.accountIdHex);
    const names = new Map<string, string>([[searcher.accountIdHex, own]]);
    const others = senderIds.filter((id) => id !== searcher.accountIdHex);
    // The viewer's private nickname goes before what was published, as in the conversation.
    const unnamed: string[] = [];
    for (const id of others) {
      const nickname = nicknameOf(id);
      if (nickname) names.set(id, nickname);
      else unnamed.push(id);
    }
    for (let start = 0; start < unnamed.length; start += IDENTITY_BATCH) {
      signal?.throwIfAborted();
      const batch = unnamed.slice(start, start + IDENTITY_BATCH);
      const identities = await unwrap(backend.commands.cachedIdentities(batch)).catch(() => []);
      for (const identity of identities) {
        const name = firstNonBlank(identity.profile?.displayName, identity.profile?.name, identity.resolvedName);
        if (name) names.set(identity.requestedId, name);
      }
    }
    return names;
  };
}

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

  const words = tokens(query);
  const key = JSON.stringify([searcher.scopeId, query, attempt]);
  const searching = words.length > 0;

  useEffect(() => {
    if (!searching) return;
    const stop = new AbortController();
    const run = async () => {
      try {
        const scopes = await scopesOf(backend, searcher.scopeId, stop.signal);
        const found = await searchAllMessages(
          backend,
          searcher.scopeId,
          scopes,
          query,
          senderNamesOf(backend, searcher),
          stop.signal,
        );
        const titles = await titlesOf(backend, searcher.scopeId, [...new Set(found.map(({ groupId }) => groupId))]);
        if (stop.signal.aborted) return;
        const results = found.map((result): ShownResult => {
          const chat = titles.get(result.groupId) ?? null;
          return { ...result, chat, chatTitle: chat ? titleOf(chat, translate.current) : "" };
        });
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

/** The chats as the list draws them, for their titles and pictures. */
async function titlesOf(backend: Backend, scopeId: string, groupIds: string[]) {
  const rows = new Map<string, PresentedChatRow>();
  await Promise.all(
    groupIds.map(async (groupId) => {
      const row = await unwrap(backend.commands.presentedChatListRow(scopeId, groupId)).catch(() => null);
      if (row) rows.set(groupId, row);
    }),
  );
  return rows;
}
