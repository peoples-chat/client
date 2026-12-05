// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Conversation/ConversationViewModel.swift (installConversationWindow).
// Puts the differences of a conversation window together. The loop that runs its commands is the timeline's.
import type { ConversationIdentity, ConversationMessage, ConversationWindowUpdate } from "./backend";

/** A window as the screens show it. A message or person that did not change is the same object as before. */
export interface ConversationState
  extends Omit<ConversationWindowUpdate, "order" | "upserts" | "removed" | "identityUpserts" | "identitiesRemoved"> {
  /** Oldest first. */
  messages: ConversationMessage[];
  /** Everybody the messages refer to, by account id. */
  identities: ReadonlyMap<string, ConversationIdentity>;
}

/** The state after an update. `before` is nothing for a snapshot, which has every message and person. */
export function applyConversationUpdate(
  before: ConversationState | null,
  { order, upserts, removed: _, identityUpserts, identitiesRemoved, ...window }: ConversationWindowUpdate,
): ConversationState {
  const rows = new Map(
    [...(before?.messages ?? []), ...upserts].map((message) => [message.timeline.messageIdHex, message]),
  );
  let identities = before?.identities ?? new Map<string, ConversationIdentity>();
  if (identityUpserts.length > 0 || identitiesRemoved.length > 0) {
    const next = new Map(identities);
    for (const id of identitiesRemoved) next.delete(id);
    for (const identity of identityUpserts) next.set(identity.accountIdHex, identity);
    identities = next;
  }
  return { ...window, messages: order.flatMap((id) => rows.get(id) ?? []), identities };
}
