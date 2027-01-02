// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-linux/app/threads.odin (the stack, thread_placement_state, thread_placement_text),
// loaders.odin (thread_of, thread_counts, timeline_quote_target), chatpane.odin (which rows a view shows), timeline.odin (the
// count of replies) and menus.odin (which rows offer Reply and Reply in thread)
// Which messages a thread has, and whether one can be answered in it, without a screen.
import { commandErrorOf, type ConversationMessage, type TimelineMessageRecord } from "../../../backend/backend";
import type { MessageKey } from "../../../i18n";

/** The message a thread message answers. Null for one outside any thread. */
export const parentOf = ({ thread }: Pick<TimelineMessageRecord, "thread">) => thread?.parentMessageIdHex ?? null;

const isMessageId = (id: string) => /^[0-9a-f]{64}$/.test(id);

/** The messages the conversation shows outside a thread: the core says which are in the thread of a message it has. */
export const mainMessages = (messages: readonly ConversationMessage[]) => messages.filter(({ threaded }) => !threaded);

/** The answers in the thread of `root`, oldest first, without their quote of it: a thread message quotes nothing. */
export function threadMessages(messages: readonly ConversationMessage[], root: string): ConversationMessage[] {
  return messages.filter(({ timeline }) => parentOf(timeline) === root).map(inThread);
}

/** A message as a thread shows it: one of a thread quotes only what the core says it quotes there. */
export function inThread(message: ConversationMessage): ConversationMessage {
  const { timeline } = message;
  if (parentOf(timeline) === null || timeline.quotesInThread) return message;
  return { ...message, timeline: { ...timeline, replyToMessageIdHex: null, replyPreview: null } };
}

/** Whether a message's menu offers Reply in thread: any message MDK has, but the root of the thread that is open. */
export const offersThread = (row: Pick<TimelineMessageRecord, "messageIdHex">, open: string | null) =>
  isMessageId(row.messageIdHex) && row.messageIdHex !== open;

export type Placement = "checking" | "ready" | "unavailable" | "error";

/**
 * Whether the open thread can be answered. MDK v0.19.0 has no call that checks it, so the window does: its root is loaded,
 * not deleted and has a sender. One that was seen and is no longer loaded stays ready: MDK checks it again when it is sent.
 */
export function placementOf(
  window: { messages: readonly ConversationMessage[] } | null,
  failed: boolean,
  root: string,
  seen: boolean,
): Placement {
  if (window === null) return failed ? "error" : "checking";
  const row = window.messages.find(({ timeline }) => timeline.messageIdHex === root)?.timeline;
  if (!row) return seen ? "ready" : "unavailable";
  return row.deleted || row.sender === "" ? "unavailable" : "ready";
}

const placementTexts: Record<Exclude<Placement, "ready">, MessageKey> = {
  checking: "threads.checking",
  unavailable: "threads.unavailable",
  error: "threads.check-failed",
};

/** What stands above the composer of a thread that cannot be answered now. */
export const placementText = (placement: Placement): MessageKey | null =>
  placement === "ready" ? null : placementTexts[placement];

/** MDK refuses a thread whose parent or root it does not have, as "thread parent is unavailable". */
export function isUnavailableParent(error: unknown): boolean {
  const failure = commandErrorOf(error);
  return failure?.code === "Runtime" && /thread (parent|root) is unavailable/.test(failure.details);
}
