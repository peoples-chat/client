// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-linux/app/loaders.odin (thread_of, thread_counts) and chatpane.odin (which rows a
// view shows)
// What core/crates/domain/src/conversation/window.rs says of a window's threads: how many answers each message has and which
// are in the thread of a message the window has. The page counted them before the core said it (docs/core-split, P4.10).
import type { ConversationMessage } from "../backend";

/** The window's rows, each with its count of answers and whether it is in a loaded message's thread. */
export function withThreads(messages: readonly ConversationMessage[]): ConversationMessage[] {
  const loaded = new Set(messages.map(({ timeline }) => timeline.messageIdHex));
  const replies = new Map<string, number>();
  for (const { timeline } of messages) {
    const parent = timeline.thread?.parentMessageIdHex;
    // A deleted answer stays in the thread and is not counted.
    if (parent !== undefined && !timeline.deleted) replies.set(parent, (replies.get(parent) ?? 0) + 1);
  }
  return messages.map((message) => {
    const parent = message.timeline.thread?.parentMessageIdHex;
    const threaded = parent !== undefined && loaded.has(parent);
    const count = replies.get(message.timeline.messageIdHex) ?? 0;
    return count === message.replies && threaded === message.threaded ? message : { ...message, replies: count, threaded };
  });
}
