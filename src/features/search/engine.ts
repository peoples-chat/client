// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Conversation/ConversationSearch.swift
// (ConversationSearchEngine),
// whitenoise-mac/whitenoise-mac/Core/WorkspaceState+GlobalMessageSearch.swift (GlobalMessageSearchEngine) and
// whitenoise-mac/whitenoise-mac/Core/GlobalMessageSearchSelection.swift
// Finding the matches of a conversation and the newest of all chats, and the cursors that step through them. The pages
// are read and matched in Rust (core/crates/domain/src/conversation/search/), where the Mac reads them in its own process: across IPC they were
// 61.8 MB for 50,000 messages. What the account does not see Rust leaves out (conversation/withheld.rs). Rust also cuts
// the query into words, picks the chats, names the senders and cuts the snippets (api/search.rs).
import type { Backend, PresentedChatRow, Snippet, TimelineMessageRecord, TimelinePage } from "../../backend/backend";
import { unwrap } from "../../backend/call";

/** Messages read at once. */
export const PAGE_LIMIT = 200;
/** An account-wide search keeps this many of the newest matches. */
export const RESULT_LIMIT = 50;

// ---------------------------------------------------------------------------------------------------------------------
// In a conversation

/** One message a conversation's search found. */
export interface ConversationSearchEntry {
  messageId: string;
  /** In lower case. */
  sender: string;
}

/**
 * The pages of a chat's history, newest first, each oldest first inside. Unlike the conversation's window, which holds a
 * few hundred rows, this reads all of it. It stops when the cursor does not move. For the links of the library.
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
    // Where MDK's page began, also at a message the account does not see (conversation/withheld.rs).
    const oldest = page.oldest ?? page.messages[0];
    if (!page.hasMoreBefore || !oldest) return;
    if (oldest.timelineAt === before && oldest.messageIdHex === beforeMessageId) return;
    before = oldest.timelineAt;
    beforeMessageId = oldest.messageIdHex;
  }
}

/** What a conversation's search found: the query's words, to mark them, and the matches. */
export interface ConversationFound {
  words: string[];
  entries: ConversationSearchEntry[];
}

/**
 * Every message of a chat that has the words of `query`, in order, oldest first: the whole history, so a count is the
 * chat's real count. No words: the query has no letter or digit, and nothing was looked for.
 */
export async function findConversationMatches(
  backend: Backend,
  scopeId: string,
  groupIdHex: string,
  query: string,
): Promise<ConversationFound> {
  const found = await unwrap(backend.commands.conversationSearchMatches(scopeId, groupIdHex, query));
  const entries = found.matches.map(({ messageIdHex, sender }) => ({ messageId: messageIdHex, sender: sender.toLowerCase() }));
  return { words: found.words, entries };
}

/** The ids of the matches, oldest first. */
export function conversationMatches(entries: readonly ConversationSearchEntry[]): string[] {
  return entries.map((entry) => entry.messageId);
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

export interface GlobalSearchResult {
  /** `groupId:messageId`. */
  id: string;
  messageId: string;
  groupId: string;
  /** Its chat as the list draws it; null when that cannot be read. */
  chat: PresentedChatRow | null;
  /** The name the core knows, or the start and end of the key. */
  senderName: string;
  timelineAt: number;
  snippet: Snippet;
}

export function abbreviated(value: string): string {
  return value.length > 12 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}

/** What a search of all messages found: the query's words, and the newest 50 matches, newest first. */
export interface GlobalFound {
  words: string[];
  results: GlobalSearchResult[];
}

/**
 * The newest 50 matches of the account's messages, newest first, in the chats of the list and the archived ones. Rust
 * reads each chat from its newest message back, until a page is older than the oldest of 50 that were found. No words:
 * the query has no letter or digit, and nothing was looked for.
 */
export async function searchAllMessages(backend: Backend, scopeId: string, query: string): Promise<GlobalFound> {
  const found = await unwrap(backend.commands.searchMessages(scopeId, query));
  const results = found.results.map((result) => ({
    id: `${result.groupIdHex}:${result.messageIdHex}`,
    messageId: result.messageIdHex,
    groupId: result.groupIdHex,
    chat: result.chat,
    senderName: result.senderName ?? abbreviated(result.sender),
    timelineAt: result.timelineAt,
    snippet: result.snippet,
  }));
  return { words: found.words, results };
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
