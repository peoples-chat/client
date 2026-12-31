// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Models/MessengerModels.swift (MessageItem.canForward),
// Features/Forwarding/MessageForwardSheet.swift (searching the chats), MessageForwardViewModel.swift
// (MessageForwardUnavailableFiles), and whitenoise-ios/whitenoise-ios/Conversation/ChatSurfacePresentation.swift
// (MessageSelectionPolicy) and MessageMutationSheets.swift (ForwardMessagePresentation)
// What can be forwarded, and choosing where to, without a screen. The core plans the forward and sends it
// (core/crates/domain/src/conversation/forward/).
import type { ForwardSource, TimelineMessageRecord } from "../../../backend/backend";
import type { Translate } from "../../../i18n";

/** iOS: the most messages one forward takes. The core takes no more (`MAX_FORWARD_COUNT`). */
export const maxForwardCount = 30;
/** iOS: the most chats one forward goes to. The core refuses more (`MAX_DESTINATION_COUNT`). */
export const maxDestinationCount = 5;

/** As the core says: text, a captioned attachment and an attachment alone. */
export const canForward = (row: TimelineMessageRecord) => row.actions.forward;

/** The selection forwards what can be forwarded in it, and is too large above 30. */
export function canForwardSelection(rows: readonly TimelineMessageRecord[]): boolean {
  return rows.length > 0 && rows.length <= maxForwardCount && rows.some(canForward);
}

/** What a forward of these messages sends, in their order. */
export const forwardable = (rows: readonly TimelineMessageRecord[]) => rows.slice(0, maxForwardCount).filter(canForward);

/** What the core is given of a message to forward: what the window shows of it. */
export function forwardSource(row: TimelineMessageRecord): ForwardSource {
  return {
    messageIdHex: row.messageIdHex,
    sourceMessageIdHex: row.sourceMessageIdHex,
    text: row.plaintext,
    media: row.media.map((outcome) => {
      if (outcome.type === "rejected") return null;
      const { fileName, mediaType, dim, thumbhash } = outcome.reference;
      return { attachmentIndex: outcome.attachmentIndex, fileName, mediaType, dim, thumbhash };
    }),
    emojiPictures: row.emojiPictures,
  };
}

// Where to

/** Those whose name has the query, ignoring case. All of them for an empty one. */
export function matching<Chat>(chats: readonly Chat[], query: string, titleOf: (chat: Chat) => string, locale?: string): Chat[] {
  const wanted = query.trim().toLocaleLowerCase(locale);
  if (wanted === "") return [...chats];
  return chats.filter((chat) => titleOf(chat).toLocaleLowerCase(locale).includes(wanted));
}

/** One more chat chosen, or one less. No more than five. */
export function toggled(chosen: readonly string[], groupIdHex: string): string[] {
  if (chosen.includes(groupIdHex)) return chosen.filter((id) => id !== groupIdHex);
  return chosen.length < maxDestinationCount ? [...chosen, groupIdHex] : [...chosen];
}

// What is sent

/** A forward the core prepared. */
export interface ForwardPlan {
  forwardId: string;
  /** Names of the files that could not be had. They are shown before anything is sent, never left out silently. */
  unavailable: string[];
  /** Whether there is anything to send once what is not available is left out. */
  sendable: boolean;
}

/** What the question about files that are not available says. */
export function unavailableMessage(plan: ForwardPlan, t: Translate): string {
  const files = plan.unavailable.join("\n");
  return t(plan.sendable ? "forward.files-left-out" : "forward.nothing-left", { files });
}
