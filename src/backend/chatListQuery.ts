// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Core/ChatList/ChatListSearchQuery.swift and ChatMuteDuration.swift
// What the chat list asks MDK. Matching happens there and never here, so the rows on screen, the count of select-all and
// the chats a bulk action runs on all come from the same query.
import {
  type ChatListCondition,
  type ChatListFilterNode,
  type ChatListView,
  type ChatListViewQuery,
  commandErrorOf,
  type OpenCommandResult,
} from "./backend";

/** MDK refuses more group ids in a query: results beyond them are counted and selected, but not shown. */
export const MAX_SHOWN_MATCHES = 500;
/** MDK allows 1024 bytes of text in a query, and the search text is in it twice. */
export const MAX_SEARCH_BYTES = 512;
/** The first page of the search results. MDK takes 1 to 100. */
export const SEARCH_WINDOW_ROWS = 100;

/** A whole view, or the part of it that meets a condition, for a tab that MDK has no view for. */
export function unfilteredQuery(view: ChatListView, condition?: ChatListCondition): ChatListViewQuery {
  return { view, filter: condition ? [{ type: "condition", condition }] : [] };
}

/**
 * The chats whose name, description or peer contains the text, or that have a visible message that does. For
 * `chatListIds`: a window refuses it. Nothing for blank text, which is no search.
 */
export function searchQuery(
  text: string,
  view: ChatListView,
  condition?: ChatListCondition,
): ChatListViewQuery | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  const needle = truncated(trimmed, MAX_SEARCH_BYTES);
  const texts: ChatListFilterNode[] = [
    { type: "text", text: needle },
    { type: "messageText", text: needle },
  ];
  if (!condition) return { view, filter: [{ type: "any", children: [1, 2] }, ...texts] };
  return {
    view,
    filter: [
      { type: "all", children: [1, 2] },
      { type: "condition", condition },
      { type: "any", children: [3, 4] },
      ...texts,
    ],
  };
}

/** Whether it is a search, as opposed to the whole list of a tab. */
export const isTextSearch = (query: ChatListViewQuery): boolean =>
  query.filter.some((node) => node.type === "text" || node.type === "messageText");

/** The window that shows what a search found. With a condition, a chat that stops meeting it leaves the window. */
export function searchWindowQuery(
  groupIds: string[],
  view: ChatListView,
  condition?: ChatListCondition,
): ChatListViewQuery {
  const listed: ChatListFilterNode = { type: "groupIds", groupIds: groupIds.slice(0, MAX_SHOWN_MATCHES) };
  if (!condition) return { view, filter: [listed] };
  return { view, filter: [{ type: "all", children: [1, 2] }, { type: "condition", condition }, listed] };
}

/** `text` cut to at most `limit` bytes of UTF-8, between two characters as the user sees them. */
export function truncated(text: string, limit: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(text).length <= limit) return text;
  let result = "";
  let bytes = 0;
  for (const { segment } of new Intl.Segmenter().segment(text)) {
    bytes += encoder.encode(segment).length;
    if (bytes > limit) break;
    result += segment;
  }
  return result;
}

export interface NotReadyRetry {
  firstDelayMs?: number;
  lastDelayMs?: number;
  /** In all, about 16 seconds with the other defaults. */
  attempts?: number;
  /** Nobody needs the answer any more. */
  signal?: AbortSignal;
}

/** Before a bulk action the wait is short, so that it reports a failure instead of hanging. */
export const REVALIDATION_RETRY: NotReadyRetry = { firstDelayMs: 100, attempts: 4 };

/**
 * Reads again while MDK still prepares the list (`ChatPresentationNotReady`): it never answers with a part of it. Any
 * other answer, and the last of them, is given as it is.
 */
export async function untilListReady<Data>(
  read: () => Promise<OpenCommandResult<Data>>,
  { firstDelayMs = 250, lastDelayMs = 4000, attempts = 8, signal }: NotReadyRetry = {},
): Promise<OpenCommandResult<Data>> {
  let delay = firstDelayMs;
  for (let attempt = 1; ; attempt += 1) {
    const answer = await read();
    const notReady = answer.status === "error" && answer.error.code === "ChatPresentationNotReady";
    if (!notReady || attempt >= attempts || signal?.aborted) return answer;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, delay);
      function done() {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        resolve();
      }
      signal?.addEventListener("abort", done);
    });
    if (signal?.aborted) return answer;
    delay = Math.min(delay * 2, lastDelayMs);
  }
}

/**
 * Whether a window's failure can pass on a later try. MDK refuses a malformed request (a bad limit, an anchor outside the
 * window, a query it cannot run) the same way every time.
 */
export function isRetryableWindowError(error: unknown): boolean {
  switch (commandErrorOf(error)?.code) {
    case "ChatWindowInvalidLimit":
    case "ChatWindowAnchorOutside":
    case "ChatWindowQuery":
    case "InvalidChatListQuery":
      return false;
    default:
      return true;
  }
}

const HOUR_MS = 60 * 60 * 1000;

/** The lengths a chat can be muted for, in the order they are offered. `null`: until the user unmutes it. */
export const muteDurations = {
  oneHour: HOUR_MS,
  eightHours: 8 * HOUR_MS,
  oneWeek: 7 * 24 * HOUR_MS,
  indefinitely: null,
} as const;

export type MuteDuration = keyof typeof muteDurations;

/** What `setChatMuted` takes. */
export function mutedUntilMs(duration: MuteDuration, now: number = Date.now()): number | null {
  const length = muteDurations[duration];
  return length === null ? null : Math.trunc(now + length);
}
