// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Models/MessengerModels.swift (MessageItem.canForward,
// contentMediaAttachments, ChatItem.canUseComposer), Features/Forwarding/MessageForwardSheet.swift (the chats offered),
// MessageForwardViewModel.swift (MessageForwardUnavailableFiles), Core/MessageForwarding.swift (MessageForwardPlan), and
// whitenoise-ios/whitenoise-ios/Conversation/ChatSurfacePresentation.swift (MessageSelectionPolicy) and
// MessageMutationSheets.swift (ForwardMessagePresentation)
// What can be forwarded, and where to, without a screen.
import type { ForwardedAttachment, MediaAttachmentOutcome, PresentedChatRow, TimelineMessageRecord } from "../../../backend/backend";
import type { Translate } from "../../../i18n";
import { resolveEmoji } from "../../emoji/customEmoji";
import { messageKind } from "../messages/rules";

/** iOS: the most messages one forward takes. */
export const maxForwardCount = 30;
/** iOS: the most chats one forward goes to. */
export const maxDestinationCount = 5;
/** What one forwarded message carries over, its attachments together: core/crates/domain/src/conversation/forward/ refuses more. */
export const maxForwardedBytes = 50 * 1024 * 1024;

const isMessageId = (id: string) => /^[0-9a-f]{64}$/.test(id);

/** The message's attachments, less the pictures of custom emoji drawn in its text: those are not forwarded. */
export function contentMedia(row: Pick<TimelineMessageRecord, "media" | "tags">): MediaAttachmentOutcome[] {
  const inline = new Set(resolveEmoji(row.tags, row.media).values());
  return row.media.filter((_, index) => !inline.has(index));
}

/** Text, a captioned attachment and an attachment alone all forward. Not a poll, nor what was deleted. */
export function canForward(row: TimelineMessageRecord): boolean {
  return (
    messageKind(row) === "chat" &&
    !row.deleted &&
    isMessageId(row.messageIdHex) &&
    (row.plaintext.trim() !== "" || contentMedia(row).length > 0)
  );
}

/** The selection forwards what can be forwarded in it, and is too large above 30. */
export function canForwardSelection(rows: readonly TimelineMessageRecord[]): boolean {
  return rows.length > 0 && rows.length <= maxForwardCount && rows.some(canForward);
}

/** What a forward of these messages sends, in their order. */
export const forwardable = (rows: readonly TimelineMessageRecord[]) => rows.slice(0, maxForwardCount).filter(canForward);

// Where to

/** A chat where the user can write: not an invitation, nor a chat that was left or is ending, nor one with a blocked person. */
export function isDestination({ row, presentation }: PresentedChatRow, blocked: ReadonlySet<string>): boolean {
  if (row.archived || row.pendingConfirmation || row.selfMembership !== "member" || row.leaveRequestPending) return false;
  if (
    row.disbanding ||
    row.lifecycleState === "disbanded" ||
    row.lifecycleState === "unrecoverable" ||
    row.lifecycleState === "reinitialized"
  )
    return false;
  const peer = presentation.peerId?.toLowerCase();
  return !(row.conversationKind === "direct" && peer !== undefined && blocked.has(peer));
}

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

/** One message as it is sent again: its text, and the attachments that could be had. */
export interface ForwardedMessage {
  text: string;
  attachments: ForwardedAttachment[];
}

/** Everything one forward sends, and the files it cannot. */
export interface ForwardPlan {
  messages: ForwardedMessage[];
  /** Names of the files that could not be had. They are shown before anything is sent, never left out silently. */
  unavailable: string[];
}

/** Whether there is anything to send once what is not available is left out. */
export const hasContent = (plan: ForwardPlan) => plan.messages.length > 0;

/** What the question about files that are not available says. */
export function unavailableMessage(plan: ForwardPlan, t: Translate): string {
  const files = plan.unavailable.join("\n");
  return t(hasContent(plan) ? "forward.files-left-out" : "forward.nothing-left", { files });
}
