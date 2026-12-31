// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/TimelineStore.swift (the optimistic rows)
// How MDK's rows show while they are tried again. What was sent shows at once as a row of the core's
// (conversation/outgoing.rs) until MDK's own row with the same token takes its place.
import type { ConversationMessage } from "../../../backend/backend";
import type { ConversationState } from "../../../backend/conversation";
import { outgoingIdOf } from "../attach/outgoing";

/** A row of this device's that MDK does not have yet: a message on its way. Nothing is done to it but a retry or a discard. */
export const isLocalRow = (messageIdHex: string) => outgoingIdOf(messageIdHex) !== null;

/** MDK's rows, by their message, that show as something else than they say. */
export type Deliveries = ReadonlyMap<string, "sending" | "sent">;

/** Those whose row does not say itself that it was sent. */
export function undelivered(deliveries: Deliveries, messages: readonly ConversationMessage[]): Deliveries {
  if (deliveries.size === 0) return deliveries;
  const sent = new Set(
    messages.filter(({ timeline }) => timeline.delivery === "sent").map(({ timeline }) => timeline.messageIdHex),
  );
  const left = new Map([...deliveries].filter(([id, status]) => status === "sending" || !sent.has(id)));
  return left.size === deliveries.size ? deliveries : left;
}

/** The window with how far its messages are while they are tried again, and after. */
export function withDeliveries(window: ConversationState, deliveries: Deliveries): ConversationState {
  if (deliveries.size === 0) return window;
  const messages = window.messages.map((message) => {
    const { timeline } = message;
    const status = deliveries.get(timeline.messageIdHex);
    if (status === undefined || timeline.delivery === "sent") return message;
    return {
      ...message,
      timeline: {
        ...timeline,
        delivery: status,
        invalidationStatus: null,
        sourceMessageIdHex: null,
        recipientConfirmed: status === "sent",
        // What is tried again has left this device, as the core says once the retries are its own (P4.11).
        actions: {
          ...timeline.actions,
          retry: false,
          delete: timeline.actions.delete === "discard" ? "own" : timeline.actions.delete,
        },
      },
    };
  });
  return { ...window, messages };
}
