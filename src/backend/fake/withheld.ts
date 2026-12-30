// SPDX-License-Identifier: AGPL-3.0-only
// What core/crates/domain/src/conversation/withheld.rs and hidden.rs do: the messages an account deleted for itself, and
// everything the people it blocked wrote, are left out of the window, the search, the pages and the gallery. An answer to
// somebody blocked keeps no preview of their words.
import type { ConversationMessage } from "../backend";
import type { FakeSafetyState } from "./safety";

/** By account, then by chat, the messages deleted for oneself: all in lower case. */
export type HiddenBook = Map<string, Map<string, Set<string>>>;

export function hide(book: HiddenBook, accountIdHex: string, groupIdHex: string, messageIdHex: string) {
  const account = accountIdHex.toLowerCase();
  const chats = book.get(account) ?? new Map<string, Set<string>>();
  book.set(account, chats);
  const group = groupIdHex.toLowerCase();
  chats.set(group, new Set([...(chats.get(group) ?? []), messageIdHex.toLowerCase()]));
}

/** What `accountIdHex` does not see: by the chat, the message and its sender. */
export function withheldOf(book: HiddenBook, safety: FakeSafetyState, accountIdHex: string) {
  const blocked = new Set(safety.blocked(accountIdHex).users.map(({ publicKey }) => publicKey.toLowerCase()));
  const hidden = book.get(accountIdHex.toLowerCase());
  const blocks = (sender: string) => blocked.has(sender.toLowerCase());
  const hides = (groupIdHex: string, messageIdHex: string, sender: string) =>
    blocks(sender) || !!hidden?.get(groupIdHex.toLowerCase())?.has(messageIdHex.toLowerCase());
  return { blocks, hides };
}

/** A window's rows as the core sends them. A row that did not change is the same object. */
export function shownRows(messages: ConversationMessage[], withheld: ReturnType<typeof withheldOf>): ConversationMessage[] {
  return messages.flatMap((message) => {
    const { timeline } = message;
    if (withheld.hides(timeline.groupIdHex, timeline.messageIdHex, timeline.sender)) return [];
    if (timeline.replyPreview && withheld.blocks(timeline.replyPreview.sender)) {
      return [{ ...message, timeline: { ...timeline, replyPreview: null } }];
    }
    return [message];
  });
}
