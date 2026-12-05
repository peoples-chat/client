// SPDX-License-Identifier: AGPL-3.0-only
// Threads. Wording from White Noise: whitenoise-linux/app/threads.odin (the bar, the root, the placement), timeline.odin (the
// count of replies) and menus.odin (the action). "empty" and "send-failed" are this app's: Linux shows nothing for them.
export const threads = {
  thread: "Thread",
  "thread-depth": "Thread · {depth}",
  "root-rule": "• THREAD •",
  replies: { one: "{count} reply", other: "{count} replies" },
  "reply-in-thread": "Reply in thread",
  checking: "Checking the original message…",
  unavailable: "Original message unavailable",
  "check-failed": "Couldn't check the original message. Please try again.",
  empty: "No replies yet",
  "send-failed": "Couldn't send to the thread",
} as const;
