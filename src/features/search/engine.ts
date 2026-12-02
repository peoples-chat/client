// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Conversation/ConversationSearch.swift
// (ConversationSearchCorpus, ConversationSearchEngine, ConversationSearchExclusions),
// whitenoise-mac/whitenoise-mac/Core/WorkspaceState+GlobalMessageSearch.swift (GlobalMessageSearchEngine) and
// whitenoise-mac/whitenoise-mac/Core/GlobalMessageSearchSelection.swift
// Reading a chat's history for a search, finding the newest matches across chats, and the cursors that step through them.
import type { Backend, TimelineMessageRecord, TimelinePage } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { isSearchableRecord, matchesSearchable, searchableText, type Snippet, snippet, tokens } from "./text";

/** Messages read at once. */
export const PAGE_LIMIT = 200;
/** An account-wide search keeps this many of the newest matches. */
export const RESULT_LIMIT = 50;

// ---------------------------------------------------------------------------------------------------------------------
// In a conversation

/** One message a conversation's search can find: its text already folded. */
export interface ConversationSearchEntry {
  messageId: string;
  /** In lower case, as the list of blocked people holds it. */
  sender: string;
  searchableText: string;
}

/** What the conversation does not show, which a search must neither count nor land on. */
export interface ConversationSearchExclusions {
  blockedSenders: ReadonlySet<string>;
  hiddenMessageIds: ReadonlySet<string>;
}

export const noExclusions: ConversationSearchExclusions = { blockedSenders: new Set(), hiddenMessageIds: new Set() };

const excludes = (exclusions: ConversationSearchExclusions, entry: ConversationSearchEntry) =>
  exclusions.blockedSenders.has(entry.sender) || exclusions.hiddenMessageIds.has(entry.messageId);

/** The same rows the account-wide search looks at. A row with nothing to read, such as a picture alone, never matches. */
export function corpusEntry(record: TimelineMessageRecord): ConversationSearchEntry | null {
  if (!isSearchableRecord(record) || record.plaintext.trim() === "") return null;
  return {
    messageId: record.messageIdHex,
    sender: record.sender.toLowerCase(),
    searchableText: searchableText(record.plaintext),
  };
}

/**
 * The pages of a chat's history, newest first, each oldest first inside. Unlike the conversation's window, which holds a
 * few hundred rows, this reads all of it, so a count is the chat's real count. It stops when the cursor does not move.
 */
export async function* historyPages(
  backend: Backend,
  scopeId: string,
  groupIdHex: string,
  signal?: AbortSignal,
): AsyncGenerator<{ messages: TimelineMessageRecord[]; hasMoreBefore: boolean }> {
  let before: number | null = null;
  let beforeMessageId: string | null = null;
  for (;;) {
    signal?.throwIfAborted();
    const page: TimelinePage = await unwrap(
      backend.commands.timelineMessages(scopeId, {
        groupIdHex,
        search: null,
        before,
        beforeMessageId,
        limit: PAGE_LIMIT,
      }),
    );
    signal?.throwIfAborted();
    yield page;
    const oldest = page.messages[0];
    if (!page.hasMoreBefore || !oldest) return;
    if (oldest.timelineAt === before && oldest.messageIdHex === beforeMessageId) return;
    before = oldest.timelineAt;
    beforeMessageId = oldest.messageIdHex;
  }
}

/**
 * Every searchable message of a chat, oldest first. Unfiltered on purpose: MDK's `search` is one literal substring, while
 * a query here matches every word, and is matched again on each keystroke against this one read.
 */
export async function loadCorpus(
  backend: Backend,
  scopeId: string,
  groupIdHex: string,
  signal?: AbortSignal,
): Promise<ConversationSearchEntry[]> {
  const pagesNewestFirst: ConversationSearchEntry[][] = [];
  for await (const { messages } of historyPages(backend, scopeId, groupIdHex, signal)) {
    pagesNewestFirst.push(messages.flatMap((record) => corpusEntry(record) ?? []));
  }
  return pagesNewestFirst.reverse().flat();
}

/** The ids of the matching messages, oldest first. */
export function conversationMatches(
  words: readonly string[],
  entries: readonly ConversationSearchEntry[],
  exclusions: ConversationSearchExclusions = noExclusions,
): string[] {
  if (words.length === 0) return [];
  return entries.flatMap((entry) =>
    !excludes(exclusions, entry) && matchesSearchable(entry.searchableText, words) ? [entry.messageId] : [],
  );
}

/** A new query lands on the newest match, the one nearest the end of the conversation. */
export const initialIndex = (count: number): number | null => (count > 0 ? count - 1 : null);

/** One step toward older matches (up), stopping at the oldest. Without a cursor it lands on the newest. */
export function olderIndex(current: number | null, count: number): number | null {
  if (count <= 0) return null;
  if (current === null || current < 0 || current >= count) return count - 1;
  return current > 0 ? current - 1 : null;
}

/** One step toward newer matches (down), stopping at the newest. Without a cursor it lands on the newest. */
export function newerIndex(current: number | null, count: number): number | null {
  if (count <= 0) return null;
  if (current === null || current < 0 || current >= count) return count - 1;
  return current < count - 1 ? current + 1 : null;
}

/** After the matches were counted again, the cursor's message again, by its id. */
export function reanchoredIndex(messageId: string | null, matches: readonly string[]): number | null {
  if (messageId === null) return null;
  const index = matches.lastIndexOf(messageId);
  return index < 0 ? null : index;
}

/** The counter counts from the newest match, so that the first one reads 1. */
export const displayPosition = (index: number, count: number) => count - index;

// ---------------------------------------------------------------------------------------------------------------------
// Across chats

/** A chat the account-wide search looks in. */
export interface SearchScope {
  groupId: string;
  title: string;
}

export interface GlobalSearchResult {
  /** `groupId:messageId`. */
  id: string;
  messageId: string;
  groupId: string;
  chatTitle: string;
  senderName: string;
  timelineAt: number;
  snippet: Snippet;
}

interface Hit {
  record: TimelineMessageRecord;
  chatTitle: string;
}

const isNewer = (a: TimelineMessageRecord, b: TimelineMessageRecord) =>
  a.timelineAt !== b.timelineAt ? a.timelineAt > b.timelineAt : a.messageIdHex > b.messageIdHex;

function retainNewest(hit: Hit, hits: Hit[]) {
  const { groupIdHex, messageIdHex } = hit.record;
  if (hits.some(({ record }) => record.groupIdHex === groupIdHex && record.messageIdHex === messageIdHex)) return;
  hits.push(hit);
  hits.sort((a, b) => (isNewer(a.record, b.record) ? -1 : 1));
  if (hits.length > RESULT_LIMIT) hits.length = RESULT_LIMIT;
}

/** What a sender is called: the own name, a nickname, a published name, or the start and end of the key. */
export type SenderNames = (senderIds: string[], signal?: AbortSignal) => Promise<Map<string, string>>;

export function abbreviated(value: string): string {
  return value.length > 12 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}

/**
 * The newest 50 matches of the account's messages, newest first, from the chats in `scopes`. Each chat is read from its
 * newest message back, until a page is older than the oldest of 50 that were found.
 */
export async function searchAllMessages(
  backend: Backend,
  scopeId: string,
  scopes: readonly SearchScope[],
  query: string,
  senderNames: SenderNames,
  signal?: AbortSignal,
): Promise<GlobalSearchResult[]> {
  const words = tokens(query);
  if (words.length === 0) return [];
  const hits: Hit[] = [];
  for (const scope of scopes) {
    signal?.throwIfAborted();
    for await (const { messages: page } of historyPages(backend, scopeId, scope.groupId, signal)) {
      for (const record of [...page].reverse()) {
        if (!isSearchableRecord(record) || !matchesSearchable(searchableText(record.plaintext), words)) continue;
        retainNewest({ record, chatTitle: scope.title }, hits);
      }
      const oldest = page[0];
      const cutoff = hits.at(-1);
      if (hits.length === RESULT_LIMIT && oldest && cutoff && !isNewer(oldest, cutoff.record)) break;
    }
  }
  signal?.throwIfAborted();
  const names = await senderNames([...new Set(hits.map(({ record }) => record.sender))], signal);
  return hits.map(({ record, chatTitle }) => ({
    id: `${record.groupIdHex}:${record.messageIdHex}`,
    messageId: record.messageIdHex,
    groupId: record.groupIdHex,
    chatTitle,
    senderName: names.get(record.sender) ?? abbreviated(record.sender),
    timelineAt: record.timelineAt,
    snippet: snippet(record.plaintext, words),
  }));
}

/** ↓ in the results: the first when none is chosen, else the next, stopping at the last. */
export function nextSelection(selected: string | null, ids: readonly string[]): string | null {
  if (ids.length === 0) return null;
  const index = selected === null ? -1 : ids.indexOf(selected);
  if (index < 0) return ids[0] ?? null;
  return ids[Math.min(index + 1, ids.length - 1)] ?? null;
}

/** ↑: the one before, stopping at the first. With none chosen there is still none, and the key goes to the field. */
export function previousSelection(selected: string | null, ids: readonly string[]): string | null {
  const index = selected === null ? -1 : ids.indexOf(selected);
  if (index < 0) return null;
  return ids[Math.max(index - 1, 0)] ?? null;
}

/** New results keep the choice only when its message is still among them. */
export const reanchoredSelection = (selected: string | null, ids: readonly string[]) =>
  selected !== null && ids.includes(selected) ? selected : null;
