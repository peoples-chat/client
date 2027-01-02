// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-ios/Conversation/MessageBubble.swift (`extension MessageBubble: Equatable`, `.equatable()`) and
// TimelineStore.swift (the projection is only made again when what it shows changed)
// Whether an update of the window changes what the screen shows. A saved draft comes as an update with a new revision and the
// same messages: the timeline is not drawn again for it, which would be once for each pause in typing. The votes and reactions
// sheets follow the core by themselves (conversation/polls/votes.rs, conversation/mutations/reactors.rs).
import type { ConversationState } from "../../../backend/conversation";
import type { ConversationWindowState } from "./conversationWindow";

/** The same plain data, as answers that were read again are. */
export function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b) || a instanceof Map || b instanceof Map) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => key in b && sameData(a[key as keyof typeof a], b[key as keyof typeof b]));
}

/** Not shown, or compared by themselves. The composer reads its draft by itself; commands read the newest revision from the window. */
const unshown: ReadonlySet<string> = new Set(["revision", "draft", "messages", "identities"]);

function sameWindow(a: ConversationState | null, b: ConversationState | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  // A message or person that did not change is the same object (`applyConversationUpdate`).
  if (a.identities !== b.identities || a.messages.length !== b.messages.length) return false;
  if (a.messages.some((message, index) => message !== b.messages[index])) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every(
    (key) => unshown.has(key) || sameData(a[key as keyof ConversationState], b[key as keyof ConversationState]),
  );
}

/** Whether `after` shows the same as `before`. */
export function sameOnScreen(before: ConversationWindowState, after: ConversationWindowState): boolean {
  if (before === after) return true;
  const keys = Object.keys(after) as (keyof ConversationWindowState)[];
  if (keys.length !== Object.keys(before).length) return false;
  return keys.every((key) => (key === "window" ? sameWindow(before.window, after.window) : Object.is(before[key], after[key])));
}
