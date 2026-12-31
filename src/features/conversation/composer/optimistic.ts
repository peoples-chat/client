// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/TimelineStore.swift (the optimistic rows) and
// whitenoise-ios/whitenoise-ios/Conversation/ComposerModel.swift (the record of a staged send)
// What was sent shows at once, before MDK answers. MDK's own row has the same token and takes its place. A media message on
// its way (#1080) is a row of the core's (conversation/outgoing.rs).
import type { ConversationMessage, MessageContent } from "../../../backend/backend";
import type { ConversationState } from "../../../backend/conversation";
import { outgoingIdOf } from "../attach/outgoing";
import { plainMessageBody } from "../messages/plainBody";

export type SendPhase =
  | "pending"
  /** This device has it; its row is about to come. */
  | "accepted"
  /** Nobody knows whether it was admitted. It is not sent again. */
  | "unknown"
  /** It was not admitted: this row is the only one there is. */
  | "failed";

export interface PendingSend {
  /** Stays when it is tried again, which takes a new token. */
  id: string;
  clientToken: string;
  /** As it is sent, with the keys of who is mentioned. */
  text: string;
  /** As it was typed. */
  shown: string;
  replyTo: string | null;
  /** Unix seconds. */
  sentAt: number;
  phase: SendPhase;
  /** What its row shows until the core's takes its place: a place or a person that was shared, else a text. */
  content?: MessageContent;
}

/** More than these are not waited for at a time. */
export const maxPending = 200;

const pendingPrefix = "pending:";
export const rowIdOf = ({ id }: PendingSend) => pendingPrefix + id;
/** The send a row stands for, if it is not MDK's. */
export const pendingIdOf = (messageIdHex: string) =>
  messageIdHex.startsWith(pendingPrefix) ? messageIdHex.slice(pendingPrefix.length) : null;
/** A row of this device's that MDK does not have yet: a text or a media message on its way. Nothing is done to it but a retry. */
export const isLocalRow = (messageIdHex: string) => pendingIdOf(messageIdHex) !== null || outgoingIdOf(messageIdHex) !== null;

function rowOf(send: PendingSend, sender: string, groupIdHex: string, target: ConversationMessage | undefined): ConversationMessage {
  const id = rowIdOf(send);
  return {
    timeline: {
      clientToken: send.clientToken,
      hasReports: false,
      poll: null,
      messageIdHex: id,
      sourceMessageIdHex: null,
      sourceEpoch: null,
      retentionSeconds: null,
      retentionExpiresAt: null,
      direction: "sent",
      groupIdHex,
      sender,
      plaintext: send.text,
      body: plainMessageBody(send.shown),
      kind: 9,
      tags: [],
      content: send.content ?? { type: "text" },
      textRuns: null,
      emojiPictures: [],
      quotesInThread: false,
      mine: true,
      delivery: send.phase === "failed" ? "failed" : "sending",
      // A row of the page's own has no menu: the composer retries and discards it.
      actions: { retry: false, reply: false, forward: false, copy: false, edit: false, delete: "none", vote: false },
      sticker: null,
      timelineAt: send.sentAt,
      receivedAt: send.sentAt,
      replyToMessageIdHex: send.replyTo,
      replyPreview: target
        ? {
            messageIdHex: target.timeline.messageIdHex,
            replyToMessageIdHex: target.timeline.replyToMessageIdHex,
            sender: target.timeline.sender,
            plaintext: target.timeline.plaintext,
            body: target.timeline.body,
            kind: target.timeline.kind,
            content: target.timeline.content,
            sticker: target.timeline.sticker,
            media: target.timeline.media,
            deleted: target.timeline.deleted,
            deletionSource: target.timeline.deletionSource,
            invalidationStatus: target.timeline.invalidationStatus,
            thread: target.timeline.thread,
          }
        : null,
      thread: null,
      media: [],
      groupSystem: null,
      edit: null,
      deleted: false,
      deletionSource: "unknown",
      deletedByMessageIdHex: null,
      invalidationStatus: send.phase === "failed" ? "local_publish_failed" : null,
      recipientConfirmed: false,
      importedFrom: null,
      historyImportProvenance: null,
    },
    references: {
      messageIdHex: id,
      sender,
      replyAuthor: target?.timeline.sender ?? null,
      mentions: [],
      mentionsTruncated: false,
      replyMentions: [],
      replyMentionsTruncated: false,
      system: null,
      reactions: { totalCount: 0, totalKinds: 0, items: [], omittedKinds: 0 },
    },
    // A send this device has not stored yet: nothing went by radio.
    radio: null,
    call: null,
    replies: 0,
    threaded: false,
    outgoing: null,
  };
}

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

/** The sends MDK's rows do not show yet. */
export function unclaimed<Send extends { clientToken: string }>(pending: readonly Send[], messages: readonly ConversationMessage[]): readonly Send[] {
  if (pending.length === 0) return pending;
  const tokens = new Set(messages.map(({ timeline }) => timeline.clientToken));
  const left = pending.filter(({ clientToken }) => !tokens.has(clientToken));
  return left.length === pending.length ? pending : left;
}

/**
 * The window with the texts MDK's rows do not show yet, at the end and in the order they were sent in, after the core's
 * rows of media messages on their way. They are no part of the past, so a window that does not reach the end has none.
 */
export function withPending(window: ConversationState, pending: readonly PendingSend[], accountIdHex: string, groupIdHex: string) {
  const texts = window.hasMoreAfter ? [] : unclaimed(pending, window.messages);
  if (texts.length === 0) return window;
  const targets = new Map(window.messages.map((message) => [message.timeline.messageIdHex, message]));
  const rows = texts.map((send) => rowOf(send, accountIdHex, groupIdHex, targets.get(send.replyTo ?? "")));
  return { ...window, messages: [...window.messages, ...rows] };
}
